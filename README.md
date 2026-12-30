# Mini SE Workflow · 三个 Agent 的开发工作流

输入一段需求，核对规格，再看项目如何从初稿走到验收通过。设计与编码角色只读取自己需要的资料。程序会在本机实际运行每版代码，记录失败请求、返工意见、逐行修改和复验结果。

**快速体验**　解压后在 Windows 双击 [启动离线演示.bat](启动离线演示.bat)。需要 Python 3.10 或更新版本以及 Windows Python 启动器 py。无需密钥或第三方依赖。浏览器打开 http://127.0.0.1:8002 。

1. 保留「待办事项管理工具」和「人工复核后返工」，点击「开始开发」，核对 5 项需求后点「确认并继续开发」。
2. 初稿通过 7/9 项。打开 A4 或 B2 查看预期与实际输出，只勾选 B2 并输入「优先检查非文本标题」，点击「交回编码 Agent」。
3. 确认复验通过 9/9 项，在「查看代码差异」核对 service.py 的改动。打开「需求追踪」查看 R5 对应的两版结果，在「协作记录」查看反馈顺序。
4. 点击「下载项目」取得代码和交付报告。在「运行记录」里可重新打开旧任务，包括等待确认或返工的任务。

完整源码还提供「图书借阅管理工具」。新建任务后选择它和「自动返工」，观察原来的 8 项业务验收全部通过，新增 12 项质量检查全部失败。切换至历史人工修订版后重新执行同样的 20 项检查。展开 S1 可以比较损坏的数据文件在请求前后的摘要。

**演示边界**　待办项目使用预置初稿与修订稿。图书项目复验历史模型产物和人工审查修订版。离线模式实际运行验收、传递意见和记录结果，模板不会按自由文本生成代码。用自定义需求时请按 [使用说明](使用说明.md) 配置 DeepSeek，调用会产生费用。

[使用说明](使用说明.md) · [架构设计](Design.md) · [评测说明](examples/评测说明.md)

## 工作流

```mermaid
flowchart LR
    R[需求 Agent] --> H{规格确认}
    H -->|补充| R
    H -->|冻结| D[设计 Agent]
    D --> C[编码 Agent]
    C --> V[并行动态验收]
    C -.可选并行节点.-> CR[代码审查 Agent<br/>复用作业1引擎]
    V --> J{门禁汇合}
    CR -.-> J
    J -->|全部通过| O[下载交付包]
    J -->|失败且有预算| F{返工方式}
    F -->|自动反馈| C
    F -->|人工选项与意见| C
    J -->|预算耗尽| E[保留失败证据]
```

## 命令行运行

在含 pyproject.toml 的源码目录执行。Linux 和 macOS 可用 python3 替换 py -3。

```powershell
py -3 -X utf8 -m mini_se_workflow --demo --web --open-browser
py -3 -X utf8 -m mini_se_workflow --demo --example todo --with-reviewer
py -3 -X utf8 -m mini_se_workflow --demo --example library --with-reviewer
py -3 -X utf8 -m mini_se_workflow --demo --example todo --repair-policy manual
```

CLI 默认自动确认和自动返工，Web 默认人工复核。原仓库的历史实验、旧界面截图和模型结果保留在 examples 中，仅对应当时版本。重做版以本地源码和本次验证记录为准。

## 功能

| 功能 | 说明 |
|---|---|
| 开发流程 | 需求 → 设计 → 编码 → 并行验收（可并行接入作业1「代码审查 Agent」）→ 交付 |
| 消息传递或状态共享 | `WorkflowState`、消息摘要、逐阶段事件、磁盘检查点 |
| 条件与循环 | 需求澄清分支、并行门禁汇合（Fork-Join）、验收分支、有预算返工循环 |
| 需求正确性 | Web 编辑/确认、需求编号追踪、冻结验收、补充后继续同一任务 |
| 错误处理 | 有限网络重试、前置输出纠正、失败节点重试、中断恢复、取消、预算不重置 |
| 结果可复核 | 代码差异、执行日志、引文核验的代码审查报告、ZIP、交付报告、独立评测 |
| 持续验证 | Windows/Ubuntu × Python 3.10/3.13，CI 上传每项日志与结果 |
| 模块扩展 | `AgentTeam` 角色替换 + `StageRegistry` / `ValidationGate` 可插拔门禁节点 |

工作台可点击流程节点查看产物。三个 Agent 按数据依赖顺序执行，独立验收用例默认最多三路并行。支持切换返工策略，未提供任意拖拽编排。

## 测试

```sh
python -X utf8 -m unittest discover -s tests -v
```

运行全部测试及离线评测：

```sh
python -X utf8 -m mini_se_workflow.verification
```

检查包括单元/集成测试、六项离线评测、单/三 Agent 离线对照和图书案例回归，均不调用模型。日志、JSON 结果和运行记录保存在 `outputs/verification/<时间-编号>/`。检查完成且全部符合预期时返回 `0`，失败或未完成不标记为通过。GitHub Actions 在 Windows/Ubuntu、Python 3.10/3.13 上运行相同检查并保存日志。

离线评测验证固定样例和流程机制，不代表真实模型能力。图书原版的质量缺陷作为回归案例保留，原版独立检查预期为 9/21，修订版为 21/21。

## 评测结果

自动化测试和离线回归对应本版。下表中的真实模型评测均沿用旧版归档，本次未发起模型请求。

| 类型 | 结果 | 说明 |
|---|---|---|
| 自动化测试 | 83 项，覆盖并行代码审查门禁、可插拔节点注册、人工返工、用例并发、图书复验、执行器、工作流、前置纠正、恢复、Web/CLI、报告和实验隔离 | 运行上方命令，以本地结果为准 |
| 离线流程与评测 | 待办 7/9 → 9/9；六项评测符合预期 | 固定响应，只验证机制 |
| 真实需求评测 | 首轮 3/6；定向复测 2/3 | [失败记录与口径](examples/评测说明.md)，不能拼成全通过 |
| 图书案例审查 | 原业务复核 9/9；新增质量检查原版 0/12、审查修订 12/12 | [原版/修订版与完整结果](examples/library-audit/审查说明.md)；修订由开发助手在工作流外完成 |
| 真实单/三 Agent 对照（前置纠正改进前） | 单 Agent 5/6，三 Agent 1/6 | [报告](examples/comparison-real.md)、[原始 JSON](examples/comparison-real.json)、[全部运行归档](examples/comparison-real.zip)；小样本不能证明一般优劣 |
| 前置纠正同期实验 | 关闭2/3、开启2/3 | [报告](examples/reliability-real.md)、[原始JSON](examples/reliability-real.json)、[归档](examples/reliability-real.zip)；观察到设计JSON纠正成功，图书仍因16384上限连续截断 |
| 图书定向复测 | 输出上限32768，自动返工一次，固定开发2/2、隐藏独立检查19/19 | [报告](examples/library-followup-real.md)、[原始JSON](examples/library-followup-real.json)、[归档](examples/library-followup-real.zip)；未人工修改代码，单次结果不代表稳定成功率 |

图书原始运行的 **8/8** 验收保持不变；新增要求单独计分，修订版独立检查为 **21/21**。保存的真实记录可审阅，重新调用模型不保证得到相同结果。

## 结构与边界

| 位置 | 职责 |
|---|---|
| `mini_se_workflow/agents.py`、`contracts.py`、`reviewer.py` | 三个核心开发角色、数据契约，以及复用作业1证据核验机制的第 4 角色「代码审查 Agent」 |
| `workflow.py`、`pipeline.py`、`models.py`、`store.py` | 编排、可插拔门禁注册表与并行汇合执行器、状态、检查点、版本和归档（位于包内） |
| `runner.py`、`llm.py` | 真实子进程验收、模型客户端（位于包内） |
| `web.py`、`static/` | 本地界面与 API（位于包内） |
| `evaluation.py`、`comparison.py`、`library_audit.py`、`verification.py` | 独立评测、对照与离线核验（位于包内） |
| `tests/`、`examples/` | 测试、固定套件、真实与离线运行记录 |

当前生成目标是使用标准库、JSON 标准输入输出的小型本地 Python 工具，最多 10 个根目录文件。不支持联网工具、安装第三方依赖或任意框架。验收有临时目录、精简环境、时间和输出限制，**不构成操作系统级安全沙箱**。本地服务一次处理一项开发任务，不提供分布式锁；远端模型请求不能立即撤回。验收通过也不能保证需求无遗漏。

架构、状态与扩展方式见 [Design.md](Design.md)，实验设置和局限见 [单 Agent 对照方案](examples/单Agent对照方案.md)、[实验报告](examples/comparison-real.md) 与 [前置纠正实验方案](examples/前置纠正实验方案.md)。
