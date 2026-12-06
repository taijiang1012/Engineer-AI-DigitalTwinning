// Localize known display values without changing API identifiers or stored data.
const labels: Record<string, string> = {
  "Set a research API access token in Connection settings.": "请在连接设置中填写研究接口访问令牌。",
  "Cannot reach the service. Check your connection and retry.": "无法连接服务，请检查网络后重试。",
  "The server response could not be loaded.": "无法读取服务器响应。",
  "The service returned data that does not match the API contract.": "服务器响应格式不符合接口要求。",
  "The mock service is temporarily unavailable. Retry or reset the test state.": "演示服务暂不可用，请重试或重置测试状态。",
  "This finding changed or is already closed. Refresh the queue before reviewing.": "该发现已变更或已关闭，请刷新队列后再审核。",
  "Could not save the decision in this browser. Enable site storage and retry.": "无法保存审核决定，请启用网站存储后重试。",
  "The model metadata could not be loaded.": "无法加载模型元数据。",
  "Bridge not found.": "未找到桥梁。",
  "Finding not found.": "未找到审核发现。",
  "This bridge has no digital twin.": "此桥梁暂无数字孪生。",
  "Broadway Bridge": "百老汇桥",
  "Fuller Road Bridge": "富勒路桥",
  "Huron Parkway Bridge": "休伦公园大道桥",
  "Washtenaw Avenue Bridge": "沃什特瑙大道桥",
  "Stadium Boulevard Bridge": "体育场大道桥",
  "Dixboro Road Bridge": "迪克斯伯勒路桥",
  "Argo Cascades Footbridge": "阿尔戈瀑布人行桥",
  "Geddes Road Bridge": "盖迪斯路桥",
  "Huron River": "休伦河",
  "Malletts Creek": "马莱茨溪",
  "Rail corridor": "铁路走廊",
  "Concrete arch": "混凝土拱桥",
  "Prestressed concrete girder (3 spans)": "三跨预应力混凝土梁桥",
  "Prestressed concrete girder": "预应力混凝土梁桥",
  "Steel girder": "钢梁桥",
  "Concrete box girder": "混凝土箱梁桥",
  "Steel truss (pedestrian)": "钢桁架人行桥",
  "Steel truss": "钢桁架桥",
  "Ann Arbor, MI · synthetic location": "密歇根州安娜堡 · 示例位置",
  "Synthetic placeholder coordinates; replace with FHWA NBI data.": "示例坐标，实际使用时需换成美国联邦公路管理局桥梁清单数据。",
  "Not provided · synthetic dataset": "未提供 · 合成数据",
  "Synthetic inspection placeholder": "示例检查条目",
  "No original inspection record attached.": "未附原始检查记录。",
  "Report parameter extraction": "报告参数提取",
  "Photo defect screening": "照片缺陷筛查",
  "Surrogate estimate refresh": "快速估算更新",
  "Possible spalling on pier cap, north face": "桥墩盖梁北侧可能有剥落",
  "Deck strain trend deviates from previous inspection": "桥面应变趋势与上次检查不同",
  "Synthetic AI finding supplied in bridges.json. Original evidence is not attached.": "示例数据中的 AI 发现，未附原始证据。",
  "Reference only; synthetic evidence. No photo or measured sensor series is attached.": "仅供参考的合成证据，未附照片或实测传感器序列。",
  "SYNTHETIC DEMO DATA - not a finite-element result, not real inspection data": "合成演示数据，不可用作有限元结果或实际检查记录。",
  "Synthetic dataset loaded": "已加载合成数据集",
  "8 placeholder bridges · supplied bridges.json · not real inspection data": "八座示例桥梁 · 来源为示例数据文件",
  "Synthetic finding queued for review": "示例发现已加入审核队列",
  "Demo dataset": "演示数据集",
  "Demo researcher": "演示研究员",
  "Finding approved for follow-up": "审核通过，待后续核查",
  "Finding rejected": "审核已驳回",
  "Changes requested": "已要求修改",
  "Accepted observation; inspection still required.": "已接受该发现，仍需检查。",
  "C40 concrete": "C40 混凝土",
  "C50 concrete": "C50 混凝土",
  "Structural steel": "结构钢",
  online: "在线",
  offline: "离线",
  Offline: "离线",
  partial: "部分在线",
  Degraded: "部分可用",
  none: "未安装",
  pending: "待审核",
  approved: "已通过",
  rejected: "已驳回",
  changes_requested: "待修改",
  approve: "通过",
  reject: "驳回",
  request_changes: "要求修改",
  running: "运行中",
  queued: "排队中",
  "geometry.part": "构件几何",
  "mesh.chunk": "网格分块",
  "boundary.condition": "边界约束",
  "load.applied": "施加荷载",
  "solver.increment": "求解增量",
  "result.frame": "结果帧",
  "job.status": "作业状态",
};

export function chinese(value: string): string {
  return Object.hasOwn(labels, value) ? labels[value] : value;
}

const replayLabels: Record<string, string> = {
  "Job started (synthetic demo)": "作业已启动（合成演示）",
  "Creating geometry": "正在创建几何",
  "Geometry complete (9 parts)": "几何创建完成（九个构件）",
  "Assigning materials": "正在分配材料",
  "Concrete assigned to all parts": "已为所有构件分配混凝土材料",
  "Materials complete": "材料分配完成",
  "Meshing (element size 0.5 m)": "正在划分网格（单元尺寸 0.5 米）",
  "Mesh quality check passed": "网格质量检查通过",
  "Mesh complete (7992 elements, 8997 nodes)": "网格划分完成（7992 个单元，8997 个节点）",
  "Applying boundary conditions": "正在施加边界条件",
  "Boundary conditions complete": "边界条件设置完成",
  "Applying loads": "正在施加荷载",
  "Self weight": "自重",
  "Wearing surface (superimposed dead load)": "桥面铺装（二期恒载）",
  "Design truck, span 1 (placeholder, not a code load)": "第一跨示例车辆荷载（非规范荷载）",
  "Loads complete": "荷载施加完成",
  "Starting solver": "正在启动求解器",
  "Solver finished": "求解结束",
  "Post-processing": "结果后处理",
  "Displacement field ready": "位移场已就绪",
  "Stress field ready": "应力场已就绪",
  "AI summary generated (synthetic)": "已生成 AI 摘要（合成数据）",
  "Job completed": "作业完成",
  "abutment_west": "西侧桥台",
  "abutment_east": "东侧桥台",
  deck: "桥面",
  "In this synthetic case the largest vertical deflection is 11.8 mm (about L/2542 of span 1) near x = 15.0 m, where the placeholder truck is applied. Spans 2 and 3 deflect less. All 20 increments converged within 4 iterations.": "在此合成算例中，最大竖向挠度为 11.8 毫米，约为第一跨跨度的 1/2542，位于示例车辆荷载作用处（x ≈ 15 米）。第二跨和第三跨的挠度较小，全部 20 个增量均在 4 次迭代内收敛。",
};
export function replayChinese(value: string): string {
  if (Object.hasOwn(replayLabels, value)) return replayLabels[value];
  return chinese(value)
    .replace(/^Increment (\d+\/\d+) converged in (\d+) iterations$/, "增量 $1 在 $2 次迭代后收敛")
    .replace(/^Added /, "已添加")
    .replace(/^Meshed /, "已划分网格：")
    .replace(/^Pinned support at /, "已设置铰支座：")
    .replace(/^Roller support at /, "已设置滚动支座：")
    .replace(/^Fixed Base support at /, "已设置固定支座：")
    .replace(/abutment_west/g, "西侧桥台")
    .replace(/abutment_east/g, "东侧桥台")
    .replace(/pier_(\d+)/g, "$1 号桥墩")
    .replace(/girder_(\d+)/g, "$1 号主梁")
    .replace(/\bdeck\+girders\b/g, "桥面与主梁")
    .replace(/\bdeck\b/g, "桥面")
    .replace(/\bresidual\b/g, "残差");
}
