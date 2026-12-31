============================================================
SmartBridge Abaqus 一键求解包 — 使用说明（中文）
============================================================

本求解包用于在装有 Abaqus 的电脑（例如密歇根大学 CAEN Windows 机房）上运行：
  1. 模态分析（Lanczos 固有频率、振型、参与系数/有效质量）
  2. 自重静力检查（*Static + 重力 *Dload GRAV，对比支座反力与估算总重）
  3. 插件模型检查（model_check.py）
  4. 自动打包结果（排除 .odb / .pkl 等大文件），并写回 manifest.json（含 inp 的 sha256）

------------------------------------------------------------
一、操作步骤（推荐双击运行）
------------------------------------------------------------
1. 【必须先完整解压】右键求解包 zip →「全部解压缩」（Extract All），
   解压到本地硬盘纯英文、无空格路径，例如：
       C:\temp\smartbridge-solve\
   注意：不要直接在压缩包预览窗口里双击 RUN-SOLVE.bat，也不要放在 OneDrive 或网络盘里。

2. 打开解压后的文件夹，确认包含：
       RUN-SOLVE.bat
       run_solve.py
       manifest.json
       model\
       tools\

3. 双击 RUN-SOLVE.bat。
   脚本会自动调用 `abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python`，
   无需电脑上单独安装 Python 或 numpy。

4. 等待运行结束，文件夹中会生成：
       results-YYYYMMDD-HHMMSS.zip

5. 回到 SmartBridge 网站的「分析结果」页，在「求解」卡片的第 ③ 步上传该 results-*.zip。
   网站会自动校验 manifest.json 中的任务号、运行号和模型 inp 的 sha256，防止错版本结果混用。

------------------------------------------------------------
二、命令行备用方法（CAEN / Abaqus 2024–2026）
------------------------------------------------------------
在 Windows 开始菜单打开 "Abaqus Command"，执行：
    cd /d C:\temp\smartbridge-solve
    abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python

如果电脑上装有独立 Python 3.8+，也可以执行：
    python run_solve.py --root .

------------------------------------------------------------
三、常见问题
------------------------------------------------------------
- 提示 "Running directly from a ZIP temporary folder"：
  请先右键 zip → 全部解压缩到 C:\temp\，再进入解压目录运行。
- 许可证不可用（FlexLM / checkout failed）：
  确认已连接校园网或 VPN，稍等 2–5 分钟后重试。
- 某一步 FAIL：
  脚本采用「单步失败不中断」设计，仍会生成 results-*.zip 与 run.log，可直接回传排查。
