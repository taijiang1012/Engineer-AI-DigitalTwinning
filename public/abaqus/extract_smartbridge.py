"""Read explicitly mapped nodal U values with ``abaqus python`` (Python 3).

No region or unit is guessed. This module can be imported without Abaqus for tests;
only the command-line entry point imports odbAccess.
"""

import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re


def read_inputs(job_path, mapping_path):
    job = json.loads(job_path.read_text(encoding="utf-8"))
    mapping = json.loads(mapping_path.read_text(encoding="utf-8"))
    validate_inputs(job, mapping)
    return job, mapping


def validate_inputs(job, mapping):
    if not isinstance(job, dict) or not isinstance(mapping, dict):
        raise ValueError("Job and mapping must be JSON objects")
    if job.get("schema") != "smartbridge-abaqus-job-v1":
        raise ValueError("Unsupported SmartBridge job format")
    if not isinstance(job.get("bridgeId"), str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", job["bridgeId"]):
        raise ValueError("Invalid bridge ID")
    if type(job.get("revision")) is not int or job["revision"] < 0:
        raise ValueError("Invalid revision")
    components = job.get("components")
    if not isinstance(components, list) or not 1 <= len(components) <= 1000:
        raise ValueError("Invalid component list")
    identifiers = [part.get("id") if isinstance(part, dict) else None for part in components]
    if any(not isinstance(identifier, str) or not identifier or len(identifier) > 80 for identifier in identifiers):
        raise ValueError("Invalid component ID")
    if len(set(identifiers)) != len(identifiers):
        raise ValueError("Duplicate component ID")
    if "modelFingerprint" in job and (not isinstance(job["modelFingerprint"], str) or not re.fullmatch(r"sb1-[0-9a-f]{16}", job["modelFingerprint"])):
        raise ValueError("Invalid model fingerprint")
    if mapping.get("schema") != "smartbridge-abaqus-mapping-v1":
        raise ValueError("Unsupported mapping format")
    if mapping.get("displacementUnit") not in ("m", "mm"):
        raise ValueError("Declare displacementUnit as m or mm; Abaqus does not store unit conventions")
    if not isinstance(mapping.get("mappings"), list) or len(mapping["mappings"]) > 1000:
        raise ValueError("Invalid mapping list")


def text(value, label):
    if not isinstance(value, str) or not value.strip() or len(value) > 200:
        raise ValueError("Missing " + label)
    return value


def finite(value, label):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("Non-finite or invalid " + label)
    return float(value)


def base_finding(index, component_id, unit):
    return {
        "id": "odb-displacement-" + str(index + 1),
        "title": "构件最大位移" if component_id else "位移结果尚未定位",
        "componentId": component_id,
        "metric": "displacement",
        "actual": None,
        "limit": None,
        "unit": unit,
    }


def region_node_labels(region, region_type):
    if region_type == "nodeSet":
        return {node.label for node in region.nodes}
    # U is nodal output. An element-set mapping explicitly means all nodes in
    # those elements, including shared boundary nodes; no nearest-node lookup.
    return {label for element in region.elements for label in element.connectivity}


def displacement_values(field, instance_name, labels):
    component_labels = tuple(field.componentLabels)
    indices = [i for i, label in enumerate(component_labels) if label in ("U1", "U2", "U3")]
    if not indices:
        raise ValueError("U has no translational U1/U2/U3 components")
    if getattr(field, "isComplex", False):
        raise ValueError("Complex displacement output is not supported")
    values = {}
    for value in field.values:
        if getattr(getattr(value, "instance", None), "name", None) != instance_name:
            continue
        label = getattr(value, "nodeLabel", None)
        if label not in labels:
            continue
        if str(getattr(value, "position", "")) != "NODAL":
            raise ValueError("U output is not NODAL")
        try:
            data = value.data
        except Exception:
            # Abaqus raises when .data is used for double-precision values.
            data = value.dataDouble
        try:
            numbers = [finite(data[i], "U component") for i in indices]
        except IndexError:
            raise ValueError("Incomplete translational displacement vector")
        magnitude = math.hypot(*numbers)
        if not math.isfinite(magnitude):
            raise ValueError("Non-finite displacement magnitude")
        if label in values:
            raise ValueError("Duplicate nodal displacement values")
        values[label] = magnitude
    missing = labels.difference(values)
    if missing:
        raise ValueError("U is missing for " + str(len(missing)) + " mapped nodes; maximum is not reliable")
    if not values:
        raise ValueError("No nodal displacement values in mapped region")
    return max(values.items(), key=lambda item: item[1])


def extract_finding(odb, entry, identifiers, index, unit):
    component_id = entry.get("componentId") if isinstance(entry, dict) else None
    known = isinstance(component_id, str) and component_id in identifiers
    finding = base_finding(index, component_id if known else None, unit)
    try:
        if not known:
            raise ValueError("Mapping does not name an exact SmartBridge component ID")
        limit = entry.get("threshold")
        if limit is not None:
            finding["limit"] = finite(limit, "threshold")
            if finding["limit"] <= 0:
                finding["limit"] = None
                raise ValueError("Threshold must be positive")
        instance_name = text(entry.get("instance"), "instance")
        region_config = entry.get("region")
        if not isinstance(region_config, dict) or region_config.get("type") not in ("nodeSet", "elementSet"):
            raise ValueError("Mapping region.type must be nodeSet or elementSet")
        region_type = region_config["type"]
        region_name = text(region_config.get("name"), "set name")
        step_name = text(entry.get("step"), "step")
        frame_requested = entry.get("frameIndex")
        if type(frame_requested) is not int or frame_requested < -1:
            raise ValueError("frameIndex must be -1 (last frame) or a nonnegative integer")
        finding["context"] = {
            "step": step_name,
            "instance": instance_name,
            "setType": region_type,
            "setName": region_name,
            "field": "U",
        }
        instance = odb.rootAssembly.instances[instance_name]
        repository = instance.nodeSets if region_type == "nodeSet" else instance.elementSets
        region = repository[region_name]
        labels = region_node_labels(region, region_type)
        if not labels:
            raise ValueError("Mapped set has no nodes")
        step = odb.steps[step_name]
        if str(getattr(step, "domain", "")) != "TIME":
            raise ValueError("Only real TIME-domain displacement output is supported")
        frames = step.frames
        frame_index = len(frames) - 1 if frame_requested == -1 else frame_requested
        if frame_index < 0 or frame_index >= len(frames):
            raise ValueError("Requested frame does not exist")
        frame = frames[frame_index]
        if getattr(frame, "associatedFrame", None) is not None:
            raise ValueError("Complex/associated frame output is not supported")
        finding["context"].update(frame=frame_index, frameValue=finite(frame.frameValue, "frame value"))
        actual_load_case = getattr(getattr(frame, "loadCase", None), "name", None)
        if actual_load_case:
            finding["context"]["loadCase"] = text(actual_load_case, "frame load case")
        if entry.get("loadCase") is not None and text(entry["loadCase"], "load case") != actual_load_case:
            raise ValueError("Requested loadCase does not match the selected frame")
        finding["context"]["unitSource"] = "用户声明的 ODB 位移单位；ODB 不包含可自动验证的单位制。"
        field = frame.fieldOutputs["U"]
        # For node sets the ODB supports a direct subset; an element set uses
        # its exact connectivity to obtain the associated NODAL U values.
        if region_type == "nodeSet":
            field = field.getSubset(region=region)
        node_label, maximum = displacement_values(field, instance_name, labels)
        finding["actual"] = maximum
        finding["context"]["nodeLabel"] = node_label
        finding["detail"] = "已读取指定集合全部节点的 U 平移位移，取所选帧的最大模长；未检查其他帧。"
        if region_type == "elementSet":
            finding["detail"] += " 单元集合按其全部连接节点取值，包含共享边界节点。"
        if finding["limit"] is None:
            finding["detail"] += " 未提供位移目标，无法判断是否超限。"
    except (KeyError, IndexError) as exc:
        finding["detail"] = "无法提取结果：指定的实例、集合、分析步或 U 输出不存在（" + str(exc) + "）。"
    except (AttributeError, TypeError, ValueError, OverflowError) as exc:
        finding["detail"] = "无法提取结果：" + str(exc)
    return finding


def extract_report(job, mapping, odb, odb_name, solver_verified=False):
    validate_inputs(job, mapping)
    identifiers = {component["id"] for component in job["components"]}
    unit = mapping["displacementUnit"]
    mapped = {entry.get("componentId") for entry in mapping["mappings"] if isinstance(entry, dict) and isinstance(entry.get("componentId"), str)}
    if len(mapping["mappings"]) + len(identifiers.difference(mapped)) > 1000:
        raise ValueError("Too many findings; use at most 1000 mappings plus unmapped component notices")
    findings = [extract_finding(odb, entry, identifiers, index, unit) for index, entry in enumerate(mapping["mappings"])]
    for component in job["components"]:
        if component["id"] not in mapped:
            finding = base_finding(len(findings), None, unit)
            finding["detail"] = "构件 " + component["id"] + " 未提供 ODB 集合映射；未推测对应位置。"
            findings.append(finding)
    report = {
        "schema": "smartbridge-abaqus-result-v1",
        "bridgeId": job["bridgeId"],
        "revision": job["revision"],
        "status": "completed" if solver_verified else "failed",
        "message": "Solver completion verified; explicitly mapped U output extracted." if solver_verified else "ODB opened, but solver completion is not verified in the matching .sta file.",
        "odb": odb_name,
        "analysis": {
            "source": "abaqus-odb",
            "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "findings": findings,
        },
    }
    if "modelFingerprint" in job:
        report["modelFingerprint"] = job["modelFingerprint"]
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path)
    parser.add_argument("odb", type=Path)
    parser.add_argument("mapping", type=Path)
    parser.add_argument("--output", type=Path, default=Path("smartbridge-result.json"))
    args = parser.parse_args()
    odb = None
    try:
        job, mapping = read_inputs(args.job, args.mapping)
        from odbAccess import openOdb
        odb = openOdb(path=str(args.odb.resolve()), readOnly=True)
        sta = args.odb.with_suffix(".sta")
        completed = sta.is_file() and "THE ANALYSIS HAS COMPLETED SUCCESSFULLY" in sta.read_text(encoding="ascii", errors="replace").upper()
        report = extract_report(job, mapping, odb, args.odb.name, completed)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
        print(args.output.resolve())
        return 0 if completed else 1
    except Exception as exc:
        # odbAccess has version-specific exception classes; every failed read
        # must produce an extraction error rather than a fabricated report.
        parser.exit(2, "Cannot extract SmartBridge results: " + str(exc) + "\n")
    finally:
        if odb is not None:
            odb.close()


if __name__ == "__main__":
    raise SystemExit(main())
