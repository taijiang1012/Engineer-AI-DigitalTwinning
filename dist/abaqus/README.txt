个人 Agent 与本地助手（Windows / macOS）

从首页下载 local-assistant.zip，解压后双击对应系统的安装程序。Windows 优先使用 CAEN Anaconda，否则使用本机 Python 3.9+。请先关闭旧的 8789 连接器。安装程序仅为当前系统用户注册登录自启。打开站点后点击「授权此浏览器」，在执行电脑上确认一次。再次打开同一浏览器会自动连接。CAEN 环境若重置用户配置，需要重新安装或配对。若要移除自启和撤销配对，可在安装包目录运行 python install.py --remove。

SmartBridge 本地 Abaqus 操作说明

模态迭代校准（本机助手 2026.12.4 起）

在安装了 Abaqus 的电脑上打开网站的“工程任务 → AI 迭代校准”。在本地选择经审核的独立 INP，需有频率分析步和 U 位移场输出。将 sensor_mapping.json 和可选的 measured.json 放在 INP 所在目录。也可以直接在页面导入六阶实测。

核对每个测点的节点、方向和左右侧配对。指定一个可调材料及弹性模量范围，单位沿用 INP。批准 R0 后会读回 ODB 并配对六阶模态。可以选择 Codex、Claude Code 或独立数值搜索。用户选择批准一轮或批准限定范围的自动迭代。默认最多复算 5 轮，允许 1 至 8 轮。

保持本页打开。切换页面、断开连接和暂停均会阻止后续自动提交。已提交的求解器作业不会被取消。重新进入可查回原作业，后续改为逐轮确认。原始 INP 保持不变，各轮结果独立保存在执行电脑的 smartbridge-jobs 目录。

仅当三个竖向与三个扭转模态逐阶满足绝对频率相对误差小于 5%、MAC 大于 0.8 时，界面才显示六阶达标。请另外审核静力平衡、索力和模态物理意义。合成示例不使用 Abaqus。

简支梁模态分析

运行 python smartbridge_connector.py，在工程任务页连接 Abaqus，填写参数并确认。作业记录包含提交的参数、进度、频率和输入文件。

可选的外部任务服务

1. 在运行 GitHub 工作流的电脑启动原仓库的任务服务，并用它打开或启动任务：
   python tools/host.py --task <任务目录> --port 8790
2. 从工程任务页下载新版连接器，在同一台电脑运行：
   python smartbridge_connector.py --fem-host-port 8790
   可同时保留原有 Abaqus 参数。端口应与运行 host.py 时一致。
3. 在同一台电脑的浏览器打开网站并连接，页面会读取仓库活动任务的实时进度。
   建模阶段等待工程师时，可直接在本页回答并继续。启动新仓库任务仍由任务服务处理。
   现有整桥模板试点的 Abaqus 进度仍在原作业区显示。

Smart Bridge 整桥建模试点

在 CAEN 上将本页提供的新版连接器与已审阅的 baseline_scan.inp、sensor_mapping.json
及原始 input.zip 准备好，然后从这些文件所在的目录启动：

   python smartbridge_connector.py --bridge-input baseline_scan.inp --sensor-map sensor_mapping.json --smart-bridge-pilot input.zip

也可以用 CAEN 的 Abaqus Python 运行同一脚本和参数。用 CAEN 内的浏览器打开项目页、
输入新连接码，选择「Smart Bridge 整桥建模试点」，分别选择原包中的 PDF 图纸和 TXT
说明。此流程在浏览器核对文件版本，仅将文件指纹和工程选择交给本机连接器。

本案例复用经过初算的整桥模板。主缆和吊杆的杨氏模量按确认来源写入作业输入文件。
Abaqus 求解和结果提取完成后，本页提供本轮 .inp 和成功保存的 .cae。文件下载到
运行浏览器的电脑。图纸、说明和求解文件不随网站发布。

一、准备并运行模型

1. 打开桥梁建模工作台，完成构件生成，输入、预览并应用参数。
   下载的 smartbridge-job.json 包含所有构件、已应用数值和模型快照标记。
   默认数值为示例；网页演示结果也会明确标为示例，不是 Abaqus 计算结果。
2. 下载 run_smartbridge.py。若要把位移结果导回网页，同时下载
   extract_smartbridge.py，把这两个脚本放在同一个文件夹。
   准备经过校核、可独立运行的 Abaqus 输入文件，定义几何、网格、材料、
   连接、边界条件、荷载和分析步。
3. 在输入文件开头、引用参数之前添加恰好一次：

   *INCLUDE, INPUT=smartbridge_parameters.inc

   按 Abaqus 参数替换语法引用导出的变量，例如：

   *ELASTIC
   <d1_elasticmodulus>, <d1_poisson>
   *DENSITY
   <d1_density>

   编号以英文字母开头，后续可用英文字母、数字、连字符和下划线，共最多 16 位。
   参数前缀用小写，连字符替换为下划线，转换后必须唯一。例：H-N1 的宽度为
   <h_n1_width>，结果映射仍须填写 H-N1。可用字段为 length、width、height、
   offsetx、offsetz、elasticmodulus、density、poisson、x、z，有高程时还包含 y。
   主缆折线各点相对构件中心的局部坐标以米计，从 1 开始，例如 <c_n_point1_x>、
   <c_n_point1_y>。模板需要自行处理中心位置、偏移、截面、单元和约束。
   运行器生成的参数文件统一使用国际单位制：长度和偏移量为米，弹性模量
   为帕，密度为千克每立方米。荷载等其余输入也应使用一致单位，例如牛顿。
   材料名称用于描述，本构属性由数值确定。只有输入文件引用的参数才会影响
   有限元模型。模板不能依赖其他 INCLUDE 文件，需先将其内容内联。
4. 确保需要分析的步输出节点位移 U 场数据，例如在合适的分析步中请求：

   *OUTPUT, FIELD
   *NODE OUTPUT
   U

   导出器只支持实数 TIME 域分析步，读取明确选择的一帧，取集合内全部节点
   平移位移的最大模长。不会把旋转量计入位移，不代表整个载荷历程的最大值。
5. 在已安装并授权 Abaqus 的电脑上，从 Python 3 终端运行：

   python run_smartbridge.py smartbridge-job.json bridge.inp

   如果找不到 Abaqus，使用 --abaqus 指定启动程序的完整路径。
   每次运行在当前目录生成单独的输出文件夹。上面命令保留旧版行为：
   只检查求解器是否完成，不提取构件位移。导入该报告不会产生构件分析发现。

二、把真实位移结果关联到网页构件

6. 自己明确指定 SmartBridge 构件与 Abaqus 实例/集合的对应关系，保存为
   smartbridge-mapping.json。以下仅为文件格式示例，G1、GIRDER-1、CHECK_NODES
   和 Load 都需要替换为你的真实编号及 ODB 中的精确名称：

   {
     "schema": "smartbridge-abaqus-mapping-v1",
     "displacementUnit": "m",
     "mappings": [
       {
         "componentId": "G1",
         "instance": "GIRDER-1",
         "region": { "type": "nodeSet", "name": "CHECK_NODES" },
         "step": "Load",
         "frameIndex": -1,
         "threshold": 0.02
       }
     ]
   }

   componentId 必须与导出文件里的构件编号完全相同，区分大小写。例如 G1
   不等于 g1。这里的编号保留原始大小写，与输入模板的小写参数变量不同。
   脚本不根据名称片段、空间距离或相似程度猜对应关系。
   集合必须位于明确指定的实例中。region.type 可为 nodeSet 或 elementSet。
   单元集合按单元的全部连接节点读取节点位移，包含共享边界节点。
   frameIndex 从 0 开始；-1 表示最后一帧，报告记录解析后的实际帧编号、
   帧值、分析步、实例、集合以及最大位移对应的节点编号。可选 loadCase
   必须与所选帧的真实载荷情况名称一致；无对应载荷情况时不要填写。

   Abaqus 不保存可自动确认的单位制。displacementUnit 必须由使用者声明
   为 m 或 mm，与实际 ODB 数值及 threshold 的单位一致。使用上面的 SI
   运行器/模板时应填写 m；0.02 m 即 20 mm。0.02 仅是格式示例，不是
   工程规范推荐限值。threshold 可以省略或为 null；此时保留实测数值，
   网页提示补充目标值，不判断超限。阈值若填写，必须为有限的正数。
7. 带着对应文件运行：

   python run_smartbridge.py smartbridge-job.json bridge.inp --mapping smartbridge-mapping.json

   求解器完成后，运行器调用 Abaqus 的 Python 读取 ODB，并在最终
   smartbridge-result.json 中附加 analysis 数据。普通 Python 没有 odbAccess，
   不能代替 Abaqus 的 Python 读取真实 ODB。
   若已有相应 ODB、同名 .sta 和当次导出的参数文件，可以单独运行：

   abaqus python extract_smartbridge.py smartbridge-job.json bridge.odb smartbridge-mapping.json --output smartbridge-result.json

   单独提取时也检查同目录同名 .sta 的成功完成标记。只有 ODB 而无成功标记，
   不会报告求解器完成。使用当次运行的原始 job 文件，不能事后替换其模型
   快照来伪装对应关系。快照用于发现版本变化，不是签名，也不能独立验证
   输入模板是否正确引用全部参数。
8. 在 SmartBridge 的 Abaqus 窗口导入最终 smartbridge-result.json。
   点击有明确构件编号的发现可选中对应构件，并查看结果、参数和修改入口。
   未提供映射时报告“无法定位”；映射中的集合/步/U 输出缺失、数值非有限
   或部分目标节点缺少 U 时保留“缺少结果”，不会填入 0，也不会猜测位置。
   缺少目标值时不判断是否超限。模型版本或快照变化后，旧报告需重新计算。
   旧版 v1 报告仍可导入；没有 analysis 时仅显示运行状态，没有模型快照时
   不能确认为当前构件结果。文件 schema 保持 v1，新增字段均为可选扩展。

三、排查与边界

求解失败时查看 abaqus.log 和 bridge.sta。求解完成但结果提取失败时，最终
报告仍保留真实求解状态，并说明没有导入构件指标；检查 extraction.log。
在 Abaqus/Viewer 中打开 bridge.odb 可检查原始场输出与历史输出。

“运行完成”仅表示求解器完成；“超过目标”仅表示指定范围、指定帧的位移
大于使用者设置的数值。两者均不自动确认原因或结构安全。当前导出器没有
应力、反力、模态、复数/频域、全时程包络或自动工程诊断功能。

开发验证：python3 scripts/check-abaqus-export.py 使用注入的 ODB 对象检查
取值、单位声明、精确映射与失败分支。它不调用真实 Abaqus，不代表已经
通过真实求解器集成验证。

接口依据：Abaqus 官方文档
https://docs.software.vt.edu/abaqusv2026/English/SIMACAECMDRefMap/simacmd-c-odbintroreadfieldpyc.htm
https://docs.software.vt.edu/abaqusv2025/English/SIMACAECMDRefMap/simacmd-c-odbintroreadregpyc.htm

三、网页实时作业及模态校准

在 CAEN 下载最新版 smartbridge_connector.py。矩形简支梁建模已包含在连接器内。
整桥模态分析需显式指定已核对、无需额外 INCLUDE/RESTART/IMPORT 文件的本地 .inp，
以及测点映射。可同时配置两个模型。在 Anaconda PowerShell 中执行，例如：

  python .\smartbridge_connector.py --bridge-input "C:\path\bridge.inp" --sensor-map "C:\path\sensor_mapping.json"

用同一台 CAEN 的浏览器打开工程任务页。
连接后选择作业类型，按顺序核对输入、人工确认并提交。

整桥输入文件的频率步必须输出节点位移 U。映射文件使用 mapping 数组，每个
测点提供 name、node_label 和 dof（U1/U2/U3）；ODB 有多个实例时须给出
instance 的精确名称。可提供 step（默认 ODB 的最后一步）。deck_pairs 是
桥面两侧同站测点在 mapping 中的零基下标对。未配置 deck_pairs 时，匹配
E<n>V 与 W<n>V。实测 measured.json 的 modes 必须含 V1、V2、V3、T1、T2、
T3，每阶有 frequency_Hz 和 sensors [{name, value}]。value 为相位对齐后的
实数振型分量，名称应与模型映射一致。

连接器在本机 smartbridge-jobs 目录按作业保存 review.json、probe.inp、ODB、
modes.json、运行日志及可成功生成的 SmartBridge.cae。可用 --output-dir 更改路径。
工程任务页也可直接导入此前保存的 modes.json，与实测数据比较。网页使用
同一组测点计算 MAC，以桥面对称性和测点参与度筛查。5% 和 0.8 是本任务
采用的数值阈值。模型版本、传感器映射、静力平衡、构件内力和可辨识性仍需复核。

English quick start: run the command above in CAEN and open Engineering Tasks
in the CAEN browser. Select the CAEN Bridge Model and Modal Calibration job
type, load measured.json, review the inputs and sensor mapping, then submit.
The original deck is preserved. A new job directory holds the input deck,
solver files, review decisions, and extracted modes. Moduli retain the deck's
units. Existing modes.json files can be compared directly in the browser.

可追加 --measured "C:\path\measured.json"，连接后点「读取 CAEN 实测文件」。
数据由同一台电脑上的连接器直接交给网页用于比较。连接器重启后，使用新的
连接码和原作业编号（结果文件夹名），即可恢复已完成的整桥作业。需要从既有
ODB 重新导出时，可用 --recover-job "C:\path\job-folder"，不重跑 Abaqus 求解。
