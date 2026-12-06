import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  RotateCcw,
  ZoomIn,
  ZoomOut,
  Scissors,
  LoaderCircle,
  Box,
  TriangleAlert,
} from "lucide-react";
export default function Bridge3D({
  model = "concrete",
  large = false,
  onSelect,
  selectedPart,
  parts = {},
  hero = false,
}) {
  const host = useRef(),
    api = useRef(),
    select = useRef(onSelect),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(false),
    [section, setSection] = useState(false),
    [cut, setCut] = useState(0),
    [retry, setRetry] = useState(0);
  select.current = onSelect;
  useEffect(() => {
    let renderer,
      controls,
      scene,
      root,
      frame,
      observer,
      disposed = false;
    setLoading(true);
    setError(false);
    const el = host.current;
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setClearColor(hero ? 0x00274c : 0xeaf0f5, 1);
      renderer.localClippingEnabled = true;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.setAttribute("role", "img");
      renderer.domElement.setAttribute(
        "aria-label",
        "Interactive 3D bridge model. Use the adjacent rotate, zoom and section controls.",
      );
      el.appendChild(renderer.domElement);
      scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 400);
      camera.position.set(32, 24, 35);
      controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, 3, 0);
      controls.enableDamping = true;
      controls.minDistance = 12;
      controls.maxDistance = 85;
      controls.maxPolarAngle = Math.PI * 0.47;
      controls.autoRotate =
        hero && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      controls.autoRotateSpeed = 0.3;
      scene.add(new THREE.HemisphereLight(0xffffff, 0x7b91a3, 2.8));
      const light = new THREE.DirectionalLight(0xffffff, 3.5);
      light.position.set(15, 30, 20);
      scene.add(light);
      const grid = new THREE.GridHelper(
        65,
        26,
        hero ? 0x375572 : 0xb7cad7,
        hero ? 0x23415f : 0xd4dfe7,
      );
      grid.position.y = -0.7;
      scene.add(grid);
      const resize = () => {
        if (!el.clientWidth || !el.clientHeight) return;
        renderer.setSize(el.clientWidth, el.clientHeight);
        camera.aspect = el.clientWidth / el.clientHeight;
        camera.updateProjectionMatrix();
      };
      observer = new ResizeObserver(resize);
      observer.observe(el);
      resize();
      api.current = {
        camera,
        controls,
        renderer,
        plane,
        scene,
        getRoot: () => root,
      };
      const disposeRoot = (obj) =>
        obj?.traverse((o) => {
          o.geometry?.dispose();
          if (o.material) {
            (Array.isArray(o.material) ? o.material : [o.material]).forEach(
              (m) => m.dispose(),
            );
          }
        });
      new GLTFLoader().load(
        "/models/" + model + ".glb",
        (gltf) => {
          if (disposed) {
            disposeRoot(gltf.scene);
            return;
          }
          root = gltf.scene;
          root.traverse((o) => {
            if (o.isMesh) {
              o.material = o.material.clone();
              o.userData.baseScaleY = o.scale.y;
              o.userData.baseColor = o.material.color.clone();
              o.material.side = THREE.DoubleSide;
            }
          });
          scene.add(root);
          setLoading(false);
        },
        undefined,
        () => {
          if (!disposed) {
            setError(true);
            setLoading(false);
          }
        },
      );
      const ray = new THREE.Raycaster(),
        pointer = new THREE.Vector2();
      let down = null;
      const pointerDown = (e) => (down = [e.clientX, e.clientY]);
      const pointerUp = (e) => {
        if (
          !down ||
          Math.hypot(down[0] - e.clientX, down[1] - e.clientY) > 5 ||
          !root
        )
          return;
        const r = el.getBoundingClientRect();
        pointer.set(
          ((e.clientX - r.left) / r.width) * 2 - 1,
          -((e.clientY - r.top) / r.height) * 2 + 1,
        );
        ray.setFromCamera(pointer, camera);
        const hit = ray
          .intersectObject(root, true)
          .find(
            (h) =>
              !renderer.clippingPlanes.length || h.point.z <= plane.constant,
          );
        if (hit)
          select.current?.(
            hit.object.userData.component ||
              hit.object.name.replace(/_\d+$/, "").replaceAll("_", " "),
          );
      };
      renderer.domElement.addEventListener("pointerdown", pointerDown);
      renderer.domElement.addEventListener("pointerup", pointerUp);
      const animate = () => {
        if (disposed) return;
        frame = requestAnimationFrame(animate);
        controls.update();
        renderer.render(scene, camera);
      };
      animate();
      return () => {
        disposed = true;
        cancelAnimationFrame(frame);
        observer?.disconnect();
        controls.dispose();
        renderer.domElement.removeEventListener("pointerdown", pointerDown);
        renderer.domElement.removeEventListener("pointerup", pointerUp);
        disposeRoot(scene);
        renderer.dispose();
        renderer.domElement.remove();
        api.current = null;
      };
    } catch (e) {
      setError(true);
      setLoading(false);
      observer?.disconnect();
      controls?.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
      return () => {
        disposed = true;
        cancelAnimationFrame(frame);
      };
    }
  }, [model, retry, hero]);
  useEffect(() => {
    if (!api.current) return;
    api.current.plane.constant = Number(cut);
    api.current.renderer.clippingPlanes = section ? [api.current.plane] : [];
  }, [section, cut, loading]);
  useEffect(() => {
    api.current?.getRoot()?.traverse((o) => {
      if (!o.isMesh) return;
      const name =
        o.userData.component ||
        o.name.replace(/_\d+$/, "").replaceAll("_", " ");
      o.material.emissive.set(name === selectedPart ? 0x695000 : 0x000000);
      o.material.emissiveIntensity = name === selectedPart ? 0.6 : 0;
      if (name === "Deck slab" && parts[name]?.thickness)
        o.scale.y = (o.userData.baseScaleY * parts[name].thickness) / 250;
      if (parts[name]?.material) {
        o.material.color.set(
          parts[name].material.startsWith("S") ? 0x62839e : 0xb6c4cf,
        );
      }
    });
  }, [selectedPart, parts, loading]);
  const move = (action) => {
    const a = api.current;
    if (!a) return;
    const offset = a.camera.position.clone().sub(a.controls.target);
    if (action === "rotate") {
      offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 9);
      a.camera.position.copy(a.controls.target).add(offset);
    } else if (action === "reset") {
      a.camera.position.set(32, 24, 35);
      a.controls.target.set(0, 3, 0);
    } else
      a.camera.position
        .copy(a.controls.target)
        .add(offset.multiplyScalar(action === "in" ? 0.85 : 1.15));
    a.controls.update();
  };
  return (
    <div
      className={
        "three-wrap " + (large ? "large " : "") + (hero ? "hero-three" : "")
      }
    >
      <div className="three-host" ref={host} />
      {loading && (
        <div className="three-message">
          <LoaderCircle className="spin" size={22} /> Loading 3D model…
        </div>
      )}
      {error && (
        <div className="three-message error">
          <TriangleAlert />
          <strong>3D preview unavailable</strong>
          <span>Enable WebGL, or inspect the parameters instead.</span>
          <button className="btn" onClick={() => setRetry((n) => n + 1)}>
            Retry preview
          </button>
        </div>
      )}
      {!hero && !error && (
        <>
          <div className="three-toolbar" aria-label="3D view controls">
            <button
              title="Rotate model 20 degrees"
              aria-label="Rotate model"
              onClick={() => move("rotate")}
            >
              <RotateCcw size={16} />
            </button>
            <button aria-label="Zoom model in" onClick={() => move("in")}>
              <ZoomIn size={16} />
            </button>
            <button aria-label="Zoom model out" onClick={() => move("out")}>
              <ZoomOut size={16} />
            </button>
            <button
              aria-pressed={section}
              aria-label="Toggle section cut"
              title="Section cut"
              onClick={() => setSection((s) => !s)}
            >
              <Scissors size={16} />
            </button>
            <button aria-label="Reset model view" onClick={() => move("reset")}>
              <Box size={16} />
            </button>
          </div>
          {section && (
            <label className="section-control">
              Section plane{" "}
              <input
                type="range"
                aria-label="Section plane position"
                min="-3"
                max="3"
                step=".1"
                value={cut}
                onChange={(e) => setCut(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      <span className="three-caption">
        {hero
          ? "INTERACTIVE DIGITAL TWIN"
          : "Illustrative " +
            (model === "truss"
              ? "truss"
              : model === "arch"
                ? "arch"
                : "girder") +
            " geometry"}
      </span>
    </div>
  );
}
