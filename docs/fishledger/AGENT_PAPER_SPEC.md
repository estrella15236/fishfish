# AGENT_PAPER_SPEC.md --- FishLedger SIGMOD 2027 Demo 论文规范

本文件供论文撰写、学术审阅、相关工作分析、图表设计、演示视频脚本和投稿检查使用。目标是形成一篇符合
SIGMOD Demo 定位、科学诚实、叙事清晰且能够被实际系统支撑的四页论文。

------------------------------------------------------------------------

## 1. 投稿定位与官方要求

投稿目标：**SIGMOD 2027 Demonstration Track**。

写作前及最终提交前，必须核对官方最新要求：

-   CFP：https://2027.sigmod.org/calls_sigmod_demos.shtml
-   Important
    Dates：https://2027.sigmod.org/calls_papers_important_dates.shtml
-   SIGMOD 2027 官方主页：https://2027.sigmod.org/
-   ACM `acmart`
    模板及出版要求：https://www.acm.org/publications/proceedings-template

当前计划基线（提交前重新核对）：

-   投稿截止：2027-01-11 23:59 AoE；
-   北京时间：2027-01-12 19:59；
-   COI：投稿截止后 24 小时，计划为北京时间 2027-01-13 19:59；
-   录用通知：2027-03-08；
-   Camera-ready：2027-04-01；
-   单份 US Letter PDF；
-   最多 4 页，标题、摘要、正文、图表和参考文献全部计入；
-   使用 ACM SigConf 9pt `acmart` 模板；
-   非双盲，作者姓名和单位按官方要求填写；
-   每位作者准备 CMT 账号、ORCID，并独立完成适用的 COI 申报；
-   Demo 视频最多 5 分钟，官方鼓励提交；按要求在线托管并将 URL
    写入摘要；
-   遵循 ACM 当前学术诚信、AI 使用和出版政策。

不得只依赖本文件中的日期或格式信息。投稿前必须以当届官方 CFP、CMT 和 ACM
模板为准。

不要隐藏、修改或压缩 ACM
模板要求的版权、引用或出版信息来挤进四页。初稿阶段就保留排版余量；实际页数以官方模板生成的最终
PDF 为准。

## 2. Demo Paper 的创新尺度

Demo Paper 不等同于 Research Paper，也不是没有学术贡献要求的产品宣传。

SIGMOD 2027 Demo 重点关注：

1.  **Audience Experience：**
    观众能否实际操作系统，是否能理解完整、有吸引力的工作流；
2.  **Intellectual Contributions：**
    系统解决什么问题、目标用户是谁、架构和关键技术是什么、相较已有系统有何贡献。

不要求为了投稿而发明新的鱼类检测或测重算法，也不应机械套用 Research
Track 的理论创新标准。

但必须说明系统贡献，证明其不是把现有模型和网页简单拼在一起。

FishLedger 的创新论证应集中在：

-   方法特定的证据契约；
-   不同观测量、证据来源和有效状态的明确区分；
-   契约失效后的派生结果撤销与依赖更新；
-   缓存观测上的交互式策略评估；
-   审核界面、统计汇总和导出的一致性。

这些是候选系统贡献，只有真实实现并通过验证后才能写成已完成贡献。

不要声称首次提出数据血缘、数据契约、质量门控或鱼类视觉分析。必须与相关工作具体比较。

## 3. FishLedger 的论文定位

推荐定位：

> FishLedger is an interactive, evidence-aware data management system
> for auditing aquatic visual observations and derived fish
> measurements.

核心问题：

来自不同视觉数据源的检测、长度、重量和参考测量具有不同证据来源、适用条件和可靠性。FishLedger
使审核者能够识别观测来源、判断派生结果是否满足方法特定条件，并在证据条件变化后更新受影响结果及审计台账。

### 贡献组织

采用"一个核心贡献、两个支撑贡献、三个演示场景"。

**核心贡献：Contract-driven evidence management**

以方法特定契约管理视觉观测与派生估值的使用资格，并在输入条件失效时更新依赖结果。

**支撑贡献一：Interactive evidence auditing**

支持交互式质量策略调整、结果撤销、证据追溯、统计更新和台账导出。

**支撑贡献二：Browser-native implementation and empirical validation**

利用浏览器端推理、缓存观测上的策略执行及公开数据集，验证系统能力和交互工作流。

三个场景：

-   FDWE：实称参考与模型估值对照，作为核心科学验证；
-   FishVIS：物理尺度启用/禁用，展示 LWR 契约和结果失效；
-   GRIIDC：水下计数，展示测量前提缺失时仍可保留的检测观测。

不要把三个数据集写成三个独立算法创新。

### 候选标题

-   `FishLedger: Contract-Driven Evidence Management for Aquatic Visual Data`
-   `FishLedger: Contract-Driven Auditing of Visual Fish Measurements`

选择与最终实际实现最匹配的标题。`Evidence Management` 通常比含义更宽的
`Evidence Governance` 更容易界定。

------------------------------------------------------------------------

## 4. 必须参考的相关研究

以下文献是前期调研建立的候选参考清单。**引用前必须核对原文、作者、年份、会议/期刊、DOI
和具体论点。**
不要只根据摘要或标题作强结论。最终四页只引用最相关的工作，不要求全部列入。

### 4.1 Demo 系统写作与交互范式

**CLEAR: A Knowledge-Centric Vessel Trajectory Analysis Platform**

-   SIGMOD 2026 Demo；
-   DOI：10.1145/3788853.3801591；
-   arXiv：2602.08482；
-   论文入口：https://arxiv.org/html/2602.08482v2

学习其海洋领域数据管理问题、原始观测与推断结果组织、证据追溯、系统架构和用户演示叙事。它是
FishLedger 最重要的应用型 Demo 写作参考。

**Demonstration of Vega-Video: Incorporating Video into the Grammar of
Interactive Graphics**

-   SIGMOD 2026 Best Demo；
-   论文：https://dominik.win/res/vega-video/vega-video-demo.pdf

学习视频与结构化数据联动、交互操作和演示图表设计。不要将视频播放、时间轴或检测框本身视为
FishLedger 的创新。

**RETRO: A Visual Tool for Understanding Cardinality Estimation Errors
For Database Education**

-   SIGMOD 2026 Demo；
-   获奖记录：https://2026.sigmod.org/sigmod_awards.shtml

学习如何将已有技术问题组织成有价值的交互式演示。引用前核验正式论文信息。

**BDI-Kit Demo: A Toolkit for Programmable and Conversational Data
Harmonization**

-   SIGMOD 2026 Demo；
-   arXiv：https://arxiv.org/abs/2604.06405

学习异构数据处理工作流的系统呈现、用户操作和 Demo 叙事。

### 4.2 数据质量、血缘与不确定性

**Zorro: Quantifying Uncertainty in Models & Predictions Arising from
Dirty Data**

-   SIGMOD 2025 Demo；
-   论文：https://www.cs.uic.edu/\~bglavic/dbgroup/assets/pdfpubls/HZ25.pdf

学习数据质量对模型预测的影响、质量阈值和交互式不确定性探索。FishLedger
的普通质量筛选不能冒充具有统计保证的不确定性分析。

**Proactively Screening Machine Learning Pipelines with ArgusEyes**

-   SIGMOD 2023 Demo；
-   DOI：10.1145/3555041.3589682；
-   论文页面：https://www.dare.uva.nl/id/f69b84fe-5b7e-4c80-b8f3-72f6bb25e9f7

ArgusEyes 已结合声明式规则、记录级血缘与机器学习流水线筛查。FishLedger
不得声称首次结合数据质量规则、ML
与血缘。应比较两者的目标任务和结果使用语义。

**Demonstration of Geyser: Provenance Extraction and Applications over
Data Science Scripts**

-   SIGMOD 2023 Demo；
-   DOI：10.1145/3555041.3589717；
-   论文页面：https://www.microsoft.com/en-us/research/publication/demonstration-of-geyser-provenance-extraction-and-applications-over-data-science-scripts/

学习真实数据血缘与普通元数据记录的区别。记录模型哈希、素材路径并不自动构成新的血缘技术。

**Automating Large-Scale Data Quality Verification**

-   Deequ 相关基础工作；
-   PVLDB 2018；
-   DOI：10.14778/3229863.3229867；
-   论文入口：https://deem.berlin/publication/automating-large-scale-data-quality-verification-vldb/

声明式数据质量约束和自动验证已有先例。FishLedger
的贡献应落实在视觉观测方法特定契约、派生结果资格及交互式失效更新，而不是普通阈值判断。

### 4.3 鱼类视觉与海洋数据系统

**Uncertainty-Aware Visualization of Fish Populations (Demo)**

-   AVI 2014；
-   Fish4Knowledge 相关工作；
-   论文页面：https://ir.cwi.nl/pub/22781

Fish4Knowledge
已涉及鱼类视觉数据、检测、分类、数据探索和不确定性可视化。不得将鱼类检测、计数、置信度筛选或海洋科学交互探索单独作为原创贡献。

**Fish4Knowledge: Collecting and Analyzing Massive Coral Reef Fish Video
Data**

-   Springer 2016；
-   DOI：10.1007/978-3-319-30208-9；
-   书籍：https://link.springer.com/book/10.1007/978-3-319-30208-9

阅读其鱼类视频数据、识别、计数和科学数据管理内容。关于其是否实现某项具体功能，必须以原文为准，不得凭空断言。

**An integrated end-to-end deep neural network for automated detection
of discarded fish species and their weight estimation**

-   Sokolova et al., 2023；
-   ICES Journal of Marine Science；
-   DOI：10.1093/icesjms/fsad118；
-   数据 DOI：10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3；
-   论文：https://academic.oup.com/icesjms/article/80/7/1911/7240285

FDWE 原始研究。原论文参考结果包括 MAE 29.74 g、MAPE
23.78%。引用时必须核对其匹配、标签和误差计算协议。

**Multi-stage image-based approach for fish detection and weight
estimation**

-   Córdova et al., 2025；
-   Biosystems Engineering；
-   DOI：10.1016/j.biosystemseng.2025.104239；
-   论文：https://www.sciencedirect.com/science/article/pii/S1537511025001758

该研究已将 FDWE 流程拆分为检测、分类和重量估计，并报告 F1-macro
92.72%、MAPE-macro 18.06%。FishLedger
采用检测---分类---回归管线不能作为新算法架构。注意 MAPE-macro
与其他平均方式不能直接比较。

### 4.4 数据集

-   FDWE：DOI `10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3`；
-   FishVIS v1.02：DOI
    `10.5281/zenodo.21682300`，https://zenodo.org/records/21682300；
-   GRIIDC：DOI `10.7266/P99AAVCN`。

核对版本、许可、原始标注、参考值含义和可再分发范围。

### 4.5 相关工作比较原则

至少比较以下方面：

  ------------------------------------------------------------------------------------------------------------------------------
  相关工作                已有能力                           FishLedger 应说明的区别
  ----------------------- ---------------------------------- -------------------------------------------------------------------
  Fish4Knowledge          鱼类视觉分析、数据探索和不确定性   方法特定测量契约、实称/估值分离及派生结果失效是否提供了新的工作流

  ArgusEyes               ML pipeline 规则筛查与记录级血缘   视觉观测及科学测量结果的使用资格管理

  Geyser                  数据科学脚本血缘提取               面向观测---估值依赖的契约状态更新

  Deequ                   声明式质量检查                     质量契约如何约束具体测量方法和派生结果

  CLEAR                   海洋轨迹知识表示、推断与证据探索   鱼类视觉测量中的异构证据和方法特定有效性

  FDWE 2023 / Córdova     鱼类检测、分类和估重               FishLedger 的系统层数据管理贡献，而非声称改进了基础算法
  2025                                                       
  ------------------------------------------------------------------------------------------------------------------------------

差异必须基于原文核验。不能只写"已有工作不支持
X"，除非已查明其真实能力边界。

------------------------------------------------------------------------

## 5. 论文写作身份与叙事视角

正式论文应以 FishLedger
系统的原创开发者和研究者身份叙述，而不是第三方评测者或项目验收者口吻。

推荐主线：

1.  我们识别到异构鱼类视觉观测中的证据管理问题；
2.  我们开发 FishLedger 来组织观测、证据和派生测量；
3.  我们设计方法特定契约和结果失效机制；
4.  我们使用真实公开数据验证系统行为；
5.  参会者可以交互检查数据、修改策略、追溯结果并导出台账。

### 分章节视角

-   Abstract：`We present FishLedger...`
-   Introduction：`To address this challenge, we design...`
-   System：`We introduce...` 或 `FishLedger maintains...`
-   Evaluation：`We evaluate our system using...`
-   Demonstration：`Participants can inspect...`
-   Related Work：客观介绍他人工作。

第一人称是推荐写法，不是要求每句都以 `We` 开头，也不是 SIGMOD
的强制格式。

### 正确划分原创归属

可以写：

-   We develop an interactive auditing system.
-   We employ an existing fish detection model.
-   We evaluate our system using FDWE.
-   We design method-specific evidence contracts.
-   We integrate regression-based weight estimation.

不能将第三方数据集、检测模型、Feret 测量方法或 LWR 公式写成本团队原创。

------------------------------------------------------------------------

## 6. 避免防御性表述，同时保持科学诚实

论文要积极解释系统实现了什么能力，而不是反复强调没有实现什么。

### 推荐改写

  -----------------------------------------------------------------------
  防御性或弱化表达                    推荐表达
  ----------------------------------- -----------------------------------
  FishLedger cannot estimate weight   FishLedger invalidates
  without calibration.                scale-dependent estimates when
                                      their calibration prerequisites are
                                      unmet.

  Our system does not guarantee       FishLedger exposes estimation
  accurate weight estimates.          errors and enables users to explore
                                      the trade-off between accuracy and
                                      coverage.

  Underwater videos are limited to    FishLedger preserves count
  fish counting.                      observations when measurement
                                      prerequisites are unmet.

  LWR estimates are not ground truth. FishLedger explicitly distinguishes
                                      measured reference weights from
                                      model-derived estimates.

  We do not propose a novel fish      FishLedger integrates established
  detection algorithm.                detection methods into a
                                      contract-driven evidence auditing
                                      workflow.

  The system is only a prototype.     We demonstrate a browser-based
                                      research prototype supporting
                                      interactive evidence inspection and
                                      policy evaluation.
  -----------------------------------------------------------------------

推荐表达必须与实际实现一致。

### 应避免的写作问题

-   不反复写
    `Our system does not...`、`We cannot...`、`This is only...`；
-   不主动针对尚未提出的审稿质疑写大段辩解；
-   不把内部停止清单和工程风险表原样放进论文；
-   不用 `novel`、`first`、`unique`、`groundbreaking` 替代具体贡献；
-   不夸大实时性、通用性、准确率或自动化程度；
-   不隐藏真实失败案例和适用边界。

### 必须保留的科学限定

-   实称参考与模型估值的区别；
-   LWR 是基于长度的估算，不是实称；
-   数据集参考个体、实例和视频库存的不同含义；
-   评估分母、匹配规则和误差计算集合；
-   模型适用域和公式适用范围；
-   未实现的功能；
-   真实失败案例和影响结论的限制。

限制应在对应方法或实验处准确说明一次，不要在摘要、引言、系统介绍和结论反复自我否定。

------------------------------------------------------------------------

## 7. 证据模型与技术主张

底层语义区分三个维度：

  维度               示例
  ------------------ -----------------------------------------------
  Observation Type   count、length、weight
  Evidence Source    measured、regression、LWR、detection
  Validity Status    accepted、rejected、unavailable、必要时 stale

一条记录可以同时包含实称参考和模型估值。某个估值失效，不应自动删除独立的原始实称参考。

### 方法特定契约

-   FDWE 直接回归：适用域、成像条件、预处理、物种范围和实际质量指标；
-   LWR：物理尺度、长度定义、单位、物种及公式系数适用性；
-   检测计数：检测有效性；唯一鱼数还需要身份关联和去重依据；
-   实称参考：可追溯原始测量字段及正确关联。

### 失效传播

例如关闭 FishVIS 物理尺度后：

-   原始视频、检测框和仍有效的像素长度保留；
-   绝对长度和依赖它的 LWR 重量失效；
-   重量统计、审核界面和导出同步更新；
-   拒绝原因保留；
-   独立实称参考不被不相关规则撤销。

可以使用轻量依赖结构和规则函数，不必开发通用图数据库。

### 缓存策略评估

记缓存观测为 E，质量策略为 P：

\[ R(P)=`\operatorname{Evaluate}`{=tex}(E,P). \]

只修改质量策略时复用已有观测；修改素材、模型或检测参数时重新计算受影响观测。

必须区分预计算回放、缓存观测重算和实时推理。

------------------------------------------------------------------------

## 8. 实验报告规范

### 8.1 FDWE

待核验的官方 split：

-   图像 train/val/test：783/204/99；
-   实例 train/val/test：1,595/424/197；
-   9 个物种；
-   测试集 197 个标注实例。

未经核验，不得将 197 个实例称为 197 个独立生物个体。

必须报告：

-   一对一 IoU 匹配规则和阈值；
-   TP/FP/FN；
-   物种分类正确性和错种处理；
-   正确接受数 K；
-   错误接受数和重复接受数；
-   coverage = K/197；
-   accepted precision 的明确定义；
-   MAE、MAPE 及实际计算样本数；
-   拒绝原因分布；
-   尽可能按物种和遮挡等级报告接受率。

MAE/MAPE 仅在预先定义的正确匹配且接受样本上计算，并明确 K。

与 FDWE 原论文 MAE 29.74 g、MAPE 23.78%
对比时，说明匹配规则、标签处理和平均方式差异。

验证集冻结策略，测试集评估冻结后的预设策略；不得根据测试结果选参。

### 8.2 Anti-Oracle

人工遮挡标注不能作为实际自动质量门控的输入。

若使用人工标签分析理想筛选效果，单独标记为 Oracle Analysis。

可见轮廓面积不等于完整鱼体面积。完整度指标必须说明计算方法和验证依据。

不得用自造 ID 证明官方数据中不存在同鱼泄漏。

### 8.3 FishVIS

现有计划数字 13 个参考个体、11/13 覆盖、长度 MAPE 2.6%、0 错种、0
重复必须重新核验。

解释 13 个参考个体与 21 个体的关系。

核对 Feret 长度是否符合 LWR 公式的长度定义、单位、物种及适用范围。

没有逐鱼实称重量时，不得报告重量准确率。

### 8.4 GRIIDC

现有计划数字：16 尾池内参考存量、15 个分析帧、每帧检出数中位数 12、30
条轨迹片段，全部重新核验。

16 是库存参考而不是逐帧真值，因此不能将 12/16 写成检测准确率。

30 条 tracklets 不等于 30 条独立鱼。明确断轨和潜在重复。

不输出缺乏依据的逐鱼重量。5473.6 g
历史群体参考不得作为当前有效测重结果。

### 8.5 契约一致性

报告预先定义的契约测试数量、通过数和异常数。测试应覆盖尺度撤销/恢复、物种条件失效、阈值变化、实称参考保留、重复汇总、拒绝原因导出、场景切换、UI/汇总/导出一致性，以及缓存重算与完整计算的一致性。

契约测试通过不等于模型在现实中绝不误识别。

### 8.6 性能

至少区分：

-   首屏加载；
-   模型下载和初始化；
-   缓存策略重算；
-   完整推理；
-   单帧实时推理；
-   视频解码与 Canvas 绘制。

报告设备、浏览器、后端、素材、测试次数及统计方式。不得把预计算回放称为实时推理。

------------------------------------------------------------------------

## 9. 四页论文结构建议

实际篇幅根据图表和 ACM 模板调整，不要机械追求精确到小数点的页数预算。

建议：

1.  **Introduction**：应用问题、数据管理挑战、系统目标和贡献；
2.  **System Overview**：架构、数据流、用户与交互；
3.  **Evidence Model and Contract
    Evaluation**：证据语义、方法特定契约、失效传播、缓存策略评估；
4.  **Empirical Validation**：FDWE
    误差---覆盖率、错误接受、契约一致性、交互延迟；
5.  **Demonstration Scenarios**：贯穿三个数据源的审核员工作流；
6.  **Related Work / References**：最相关系统的区别及引用。

推荐图表：

-   Fig. 1：系统架构与证据依赖关系；
-   Fig. 2：FDWE 误差---覆盖率曲线；
-   Fig. 3：具有编号和状态变化标注的演示截图；
-   Table 1：科学验证、契约一致性和交互性能。

图表应解释核心机制，而不是简单拼贴全部网页截图。

------------------------------------------------------------------------

## 10. Demo 场景与视频

演示主线始终是同一位渔业观测数据审核员生成可追溯、可审核的科学观测台账。

推荐顺序：

1.  查看不同来源的视觉记录及证据来源；
2.  FDWE 中查看单尾鱼实称与估值；
3.  修改质量策略，查看接受、拒绝及原因；
4.  FishVIS 关闭尺度，观察派生长度和重量失效；
5.  恢复尺度，查看结果恢复；
6.  GRIIDC 检查水下计数和断轨案例；
7.  在统一 Audit Panel 中追溯并导出台账。

视频目标时长约 4 分 30 秒，不超过官方 5
分钟限制。应包含英文字幕、无登录访问的测试链接和实际操作过程。

不把视频剪辑成只有预制动画和宣传口号的产品广告。

------------------------------------------------------------------------

## 11. 论文撰写检查清单

### 学术定位

-   [ ] 读者能否在摘要和引言中快速理解 FishLedger 是什么？
-   [ ] 是否明确目标用户和实际数据管理问题？
-   [ ] 是否有一个清晰的核心贡献，而不是罗列功能？
-   [ ] 是否解释相较 Fish4Knowledge、ArgusEyes、Geyser、CLEAR
    的具体区别？
-   [ ] 是否避免声称已有方法和数据集为本团队原创？

### 科学准确性

-   [ ] 每个数字是否能追溯到真实运行记录？
-   [ ] FDWE 的 197 分母是否准确限定为标注实例？
-   [ ] 是否区分实称、直接回归、LWR 和检测计数？
-   [ ] 是否遵守 Anti-Oracle 规则？
-   [ ] 是否报告错误接受和拒绝代价？
-   [ ] FishVIS 长度定义与 LWR 公式是否匹配？
-   [ ] GRIIDC 是否避免把库存数当逐帧真值？
-   [ ] 所有未实现功能是否从完成时态主张中移除？

### 写作质量

-   [ ] 是否采用研究者/系统开发者口吻？
-   [ ] 是否避免第三方评测报告口吻？
-   [ ] 是否避免反复使用否定式防御性表达？
-   [ ] 是否避免夸大创新、通用性、准确率和实时性？
-   [ ] 是否保留必要的科学限制？
-   [ ] Related Work 是否公平、具体且有原文依据？

### 投稿格式

-   [ ] 是否使用当届官方 ACM 模板？
-   [ ] 是否 US Letter 且总计不超过 4 页？
-   [ ] 是否包含标题、摘要、图表和参考文献？
-   [ ] 是否没有修改页边距、栏间距、行距或隐藏模板必要信息？
-   [ ] 作者、单位、CMT、ORCID 是否正确？
-   [ ] 视频 URL 是否按官方要求放入摘要？
-   [ ] 每位作者是否完成适用的 COI 申报？
-   [ ] 最终 PDF 是否由干净环境重新编译并检查？

------------------------------------------------------------------------

## 12. 写作交付方式

用户要求撰写论文时：

1.  先核对系统实际实现和实验记录；
2.  明确每段文字要支撑的主张；
3.  直接交付可用于投稿的英文文本；
4.  需要时补充中文解释和修改理由；
5.  对缺失数字使用明确占位符，不得编造；
6.  引用必须对应真实阅读和核验过的来源；
7.  不把模拟审稿意见当成官方评审结论。

论文最终应做到：

**以研究者身份提出问题，以系统开发者身份介绍设计，以实验者身份验证贡献，以用户视角展示价值。**
