# 北京租房助手 · 详情

## 定位

这是一个运行在 DeepSeek Harness 宿主内的对话找房插件。目标不是做“全平台房源数据库”，而是在不登录第三方平台账号、不绕验证码的前提下，尽量从公开可读的来源取得真实候选，帮用户做有依据的初筛，再靠对话反馈逐步收敛。

## V1 来源与边界

| 来源 | V1 使用方式 | 已知限制 |
| --- | --- | --- |
| 贝壳找房（北京） | 公开租房列表页 | 详情页会触发验证码，因此只读取列表卡上的信息；字段缺失时如实提示 |
| 房天下（北京） | 公开租房列表页 + 可公开访问的详情页 | 依赖页面结构；来源更新时可能需要维护解析器 |
| Wellcee（北京） | 公开列表 API + 公开详情页 | 以英文/中文个人发布为主；字段完整度因帖而异 |

未纳入 V1 的来源：58 同城/安居客/赶集（反复出现验证码或反爬跳转）、我爱我家（租房列表跳登录）、相寓（页面不返回可读房源列表）、巴乐兔（PC 端暂停服务）、自如（脚本壳/未有可证实公开列表入口）、小红书/闲鱼（列表依赖客户端脚本与登录，开放平台接口不是通用消费级搜索）、豆瓣小组（小组列表可读但主题详情返回 403，且存在非房源讨论）。这些结论是 2026-12-14 的本机匿名访问测试，不等于对来源未来行为的保证，也不构成法律意见。

关于“明确指定小区”：当前来源适配器只抓通用公开列表/详情，不在匿名不可用或会忽略关键词的来源上强行按小区抓取（实测贝壳按小区关键词跳登录、房天下关键词搜索仍返回通用列表）。因此 `criteria.communities` 的语义是“在本轮已抓到的公开候选里严格只留这个小区”；找不到就返回空结果和 `no_matches`，绝不推荐其他小区。若需要更广的指定小区覆盖，需要用户自行在来源页面筛选并提供更多候选，或以后接入合法可用的检索方式。

“公开可读”只说明匿名请求能返回内容，不确认平台的服务条款允许自动访问；部署/分发前应自行核对各来源最新 robots 与条款。插件已内置低请求量默认值、明确失败提示，不提供绕过登录、验证码、删除/修改数据的工具。

## 数据流

1. **条件**：`criteria` 存在当前会话状态里；助手根据用户的话增量调用 `rental_search({criteria:{...}})`，省略字段保留旧值，`null` / `[]` 清除。
2. **抓取**：`RentalService._fetchAll` 并行请求三个来源适配器，各自返回归一化房源、页数、成功/失败和页内总数。结果缓存在会话候选池中。
3. **评估**：`evaluateCandidate` 只按可核对的条件做硬过滤（预算、区、租赁方式、数量区间、明确指定的小区、必须/不想要项、看图硬结论、高德路线核验出的超时）。未知值不能默认算满足：**租赁方式未标明，或“必须有近地铁/有电梯”等来源没有肯定证据时，直接排除**；只有客厅、独立卫浴这类可由看实拍图确认的必须项，文字不确定时才保留并进入看图队列。**指定小区和已启用的商圈位置条件，没有对应位置元数据也必须排除而不是放行**。租赁方式为“整租”时只保留整租；为“合租”时保留来源标注的合租、合租主卧、合租次卧等合租子类。没有高德核验时的免费通勤粗估和直线距离只参与排序，不会作为超时淘汰依据。**目标地址是 P0**：作为 `anchor` 的地址缺失或无法定位时，本轮在评估后直接阻断，返回空 `results` 和 `blockingIssue`，不会拿不相关房源顶替。
4. **排序**：`rankCandidates` 在内部综合主要/次要类型、相对值指标、偏好项和 caution 计算 score。只要用户给了目标地址，通勤/距离就占综合分数约 80%（通勤优先时约 82%），其余才是用户选择的品质/性价比等偏好，避免明显更远的房源因装修或低价排在近处房源前面。内部接近度 `proximityScore` 同时有估算分钟和直线距离时取两者归一化后的加权值（距离权重 0.6、时间权重 0.4，分别以 18 km、90 分钟作为归一化尺度并截到 0–1）；只有其一就用可用项。没有可用接近度的候选会乘以 0.5，不能靠其他偏好反超。`mode=both` 的分钟参考值取公交与驾车可用估算的均值，避免用较短驾车时间掩盖较慢公交通勤。偏好命中最多加 0.05 分，caution 最多扣 0.05 分，不能颠覆目标距离。`publicRank` 是公开字段白名单，明确不返回 score、内部接近度、value index、中位数等内部数字。
5. **展示前看图**：如果存在 `imageNeeds` 且无法由文字确认，结果 `presentationReady=false`，返回 `inspectionQueue`。助手必须先调用 `rental_inspect_images` 把照片带入对话，再用 `rental_record_image_finding` 记录证据，最后重新 `rental_search`。没有照片、下载失败或看不出来时不能猜测“有/没有”。
6. **展示**：每轮最多 8 张卡；`presentationReady=true` 时服务会下载并保存各候选的真实封面图，`rental_search` 的工具文本给出 `imageAttachmentId`、`image`、`commuteText`、`previewPath` 与可直接用于助手回复的 `previewMarkdown`。DSH 的通用工具卡不会把自定义工具返回的图片块显示成缩略图；助手必须把每条的 `previewMarkdown`（指向本机已保存的 DSH 附件绝对路径）原样放在卡片首行，由 DSH 的助手 Markdown 渲染成可预览、可点开放大的本地图片。工具同时保留图片块供模型查看；没有 `imageHostPath`（例如非文件后端或测试）时 `previewPath/previewMarkdown` 为 null，应如实说明无法本地预览。下载/保存失败的结果带 `imageError`，不伪造图片。`previouslyShown` 基于已推荐集合；`newBatch:true` 只从没推荐过的房源中补足。`coverageSummary` 和 warnings 与结果一起提供，避免“静默不全”。
7. **反馈**：用户改变条件/偏好时，助手先告诉用户调整了什么，再带着增量 criteria 重新搜索；`rental_reset` 清空当前会话状态并返回新版三行开场白。

## 首次使用与提示

插件注册一个 `beijing-rental-advisor` skill、一段系统提示和四个工具。首次找房时 assistant 先发这段开场白并等待回答，不先抓取：

> 你想围绕公司的通勤距离选房子，还是在当前房子附近找？  
> 有没有什么具体要求，比如合租、预算、硬件设施等？  
> 如果方便，也发我一下你的现住址（或当前位置）和公司地址，我来算通勤时间。

用户回答后，assistant 从自然语言中提取真正明确的硬条件，其余作为偏好或未知，不应替用户编造预算、区或通勤时限；之后每次最多追问一个最关键的缺失项。开场白收集方向、需求与地址是用户允许的第一次信息收集，不等同于允许多轮问卷。

## 工具

| 工具 | 用途 | 关键点 |
| --- | --- | --- |
| `rental_search` | 评估/排序/返回候选 | `criteria` 增量；`refresh` 默认 false；`newBatch` 换一批；`pagesPerSource` 1–5；输出含 `status`、`presentationReady`、`results`、`inspectionQueue`、`coverageSummary`、`commuteReport`、`blockingIssue`；就绪结果带真实封面图片块、`commuteText`、`commuteTimes`（含估算/直距标记）、`previewPath` 与 `previewMarkdown` |
| `rental_inspect_images` | 把某套房源的 1–6 张图带入对话 | `listingId` 来自候选卡/候选池；可用 `startIndex`、`limit` 翻页；图像以 `image` 内容块返回，每张图也有本地 `previewPath/previewMarkdown`，另有 `nextStartIndex`、`hasMore` |
| `rental_record_image_finding` | 记录对图片面的观察 | `visible` / `not_visible` / `suspected` / `unknown`；`not_visible` 只有 `confidence=high` 且证据充分时才在下次搜索硬排除；`suspected` 或 `low` 保留并提示未确认 |
| `rental_reset` | 清空当前会话的找房状态 | 返回 `openingQuestion`（新版三行开场白）；assistant 原样发给用户并等回答 |

### 条件字段速览

- `budgetMin` / `budgetMax`（元/月）；也可用 `budget` 别名传单个上限或 `"2000-3000"`。
- `rentType`：`整租` / `合租`。
- `districts`、`businessAreas`：北京区名、较宽的商圈或位置关键词。`businessAreas` 是商圈级模糊筛选，不能用来表达“只租某个小区”。
- `communities`：用户明确指定要租在其中的小区/公寓/楼宇名（字符串数组）。这是精确位置硬条件：候选必须提供 `community`，规范化后与指定名相等或完整包含指定名；小区未知或为丰台等其他小区的候选一律排除，不会因为属于同区、同商圈或通勤方向相同而放行。小区名缺失时工具返回 `no_matches`，不推荐替代小区。只有用户明确同意放宽到附近/商圈时才改用 `businessAreas`。
- `bedroomsMin/Max`、`bathroomsMin/Max`、`areaMin/Max`。
- `mustHave`、`mustNotHave`、`preferred`：中文条件短语；“客厅/独立卫浴”出现在 `mustHave` 时会自动加入 `imageNeeds`。其他必须项（如近地铁、有电梯）需要来源文字明确支持，未标明就排除；仅照片可确认的客厅/独立卫浴才允许先进入看图队列。`rentType` 的“合租”兼容合租主卧/合租次卧，未知租赁方式不算满足。
- `imageNeeds`：`living_room` / `private_bathroom`。
- `primaryType`、`secondaryType`：`commute`、`value`、`quality`、`shared`、`shortTerm`。
- `commute`：`{ origin, destination, anchor: work|home, mode: transit|driving|both, maxMinutes }`。`origin` 是现住址或当前位置，`destination` 是公司/学校；`anchor` 决定按哪一端的通勤/直线距离排序以及 `maxMinutes` 上限针对哪一端（只有 `origin` 时默认 `home`，否则 `work`）。两个地址都提供时分别计算到公司、到现住址的路线/距离。只要目标地址定位成功就始终计算直线距离，并在路线不可用时作为排序代理；有目标地址时它/通勤占据排序主导权重（详见下一节）。`maxMinutes` 只有对应的高德路线核验成功时才执行硬过滤；配置高德 Key 后每轮只对预排名靠前的一小批候选（默认最多 24 套）查询，其余明确标为未核验。没有高德 Key 时自动使用免费地图粗估，详见下一节。插件不会从浏览器取定位；只使用用户文字提供的地址。

### 通勤：默认免费粗估与可选高德核验

- 未配置 `amapKey` 时，`lib/free-commute.js` 使用公开的 Photon（komoot，基于 OpenStreetMap）定位地址和小区，用 FOSSGIS 的公共 OSRM 路网接口取得自由流驾车距离/时间；公交时间按道路里程换算成有意偏宽的区间。候选定位顺序为：已有经纬度（如 Wellcee）→ 小区名 → 商圈名；**不再用“区中心点”冒充房源位置**，无法匹配具体小区/商圈的候选会明确标为未估算/无直距，不参与距离数值排序。`commuteReport.originAddress/destinationAddress` 给出实际匹配到的地点，可能只是邻近地名，因此只能算粗估。Photon 请求遵守约 1 秒间隔，遇到 429/5xx 或短暂网络错误会在限速内退避重试少量次数，避免被限流后把后续候选全部算错。
- **直线距离兜底**：每个成功定位到目标地址的候选都会计算到公司/到现住址的球面直线距离（Haversine），字段 `commuteTimes.straightLineDistanceMeters`、`homeStraightLineDistanceMeters`。工具输出 `commuteReport.distanceAvailable`（有直距的候选数）、`routeEstimationError`（路网路线为何没有算成）和 `distanceFallback`。路网服务不可用或没有可用路线时**不再阻断整轮**：仍然返回结果，用直距参与排序，并在 `commuteTimes.message`、`notices`、卡片 `keyTags/commuteText` 明确写“直线距离仅用于排序，不是通勤时间”。只有目标地址定位失败/缺失，或连直距都无法取得时才阻断。
- 估算结果带 `commuteTimes.estimated: true`、`commuteReport.engine: "osm-estimate"`、`report.estimated: true`（以及 `configured:false`、贡献者归属）。公交会有 `transitMinutesMin/Max` 与中间参考值 `transitMinutes`；驾车只有分钟和距离。它们不包含实时拥堵、班次、换乘或步行接驳，不能称为实际路线或高德核验。只有直距时 `commuteText` 写例如“到公司：直线约 2.0 公里（仅用于距离排序，不是通勤时间）”，`keyTags` 为“到公司直线约 2.0 公里”“仅按直线距离排序”等；不得显示成分钟数。
- **免费粗估/直距只用于排序，不用于硬过滤**：即使估算时间超过 `maxMinutes`，候选也保留，`cautions` 会明确写“免费地图估算…不用于上限硬筛选”。只有没有 `estimated` 标记的高德核验结果才会触发通勤超时排除。
- **目标距离主导排序**：目标地址定位成功后，每个候选以球面直线距离为主要接近度信号（0.6 权重），有估算分钟时再叠加时间信号（0.4 权重）；两者都会先按固定尺度归一化，只有直距时直接用直距。无论主要偏好是通勤还是品质/性价比等，综合分数约 80%–82% 都给目标接近度（通勤优先时其余 18% 仅用于同距离附近取舍；其他偏好时接近度 80% + 所选偏好 20%），明显更远的候选不能靠装修或低价反超；无可用距离的候选会被降权。这个权重与归一化值只在内部使用，绝不向用户输出分数。直距不冒充时间，也不用于硬上限。
- 这些公共接口无需 Key，但要求合理使用且不保证可用性。插件对地理编码和路由请求做了请求间隔与进程内地理编码缓存，最多预估 24 套候选；OSRM 失败或未返回路线时保留已算出的直距，写 `routeEstimationError` / `commuteTimes.message`，不会编造分钟数。目标地址本身定位失败或完全没有任何可用位置/直距时才写 `commuteReport.error` 并阻断。
- 配置 `amapKey` 时优先走原来的高德路径并保留更准确的路线/换乘/费用字段；`amap.js` 与免费估算都在每轮只处理按无通勤条件预排名靠前的一小批候选（默认最多 24 套），其余候选标为未核验/未估算。

### 结果状态

- `ok`：有可展示或待看图筛选的候选。
- `address_unresolved`：作为搜索方向的目标地址（`blockingIssue.role` 为 `origin` 或 `destination`）无法定位；`results=[]`，助手只说明该地址没定位成功并请用户更换/补充更完整地址，绝不推荐替代房源。
- `address_missing`：选择了围绕公司或现住址找房，但缺少对应的目标地址；`results=[]`，只向用户补问或请其补充地址。
- `commute_unavailable`：目标地址虽已提供，但换算通勤/直线距离所需的查询整体失败，连一条可用直距都没有；`results=[]`，如实说明并请用户补充更具体的地址或稍后再试，不推荐其他房源。若路网估算失败但直距可用，状态仍是 `ok`，并带 `commuteReport.routeEstimationError` 与直距提示，不进入此阻断状态。
- `no_matches`：候选池存在但本轮条件下没有通过筛选的。若设置了 `communities`，说明本轮抓取到的来源候选里没有找到该小区；这不是“全平台没有”，也不能拿同区或附近的别的小区替代。
- `no_new`：没有未推荐过的候选可补。
- `sources_failed`：全部来源失败。
- `needs_criteria`：没有可执行的找房条件。

## 内部相对值（用户不可见）

内部 `value` 只在同一来源、同租赁方式、同卧室数、同区的样本量至少为 3 时才比较；优先用每平方米月租，不足时退回月租本身，并限制其对排序的相对影响。样本不足时该维度使用中性值，不生成“性价比指数”。该数字与通勤排序权重仅用于排序，不写入公开结果、不向用户解释成客观评分；卡片只展示直距、估算区间和“仅用于距离排序，不是通勤时间”等可复核字段。

## 隐私与持久化

- 平台账号、密码、cookie 从不索取、不保存；没有登录流程。
- 只在宿主进程内存保存 `Map<sessionId, state>`；按会话隔离。重载插件/重启进程会丢失；没有跨会话用户画像或长期偏好。
- 发送给来源站的只有普通列表/详情/图片 GET 请求。未配置高德 Key 的默认粗估会把用户提供的现住址/公司地址文本、候选已有的经纬度，或由区/商圈/小区拼出的查询发给公开的 Photon 与 FOSSGIS OSRM 服务；配置高德 Key 后这些信息发给高德。请勿提供不希望向这些服务发送的敏感地址。`previewPath/previewMarkdown` 只是本机附件路径和助手展示字段，不额外上传到来源站。
- 日志不写用户条件到持久文件。异常只返回简短错误文本。

## 配置

默认不需要任何 Key。可选的高德配置走宿主进程变量 `AMAP_WEB_SERVICE_KEY` / `AMAP_WEB_KEY`，或插件配置 `amapKey` / `amap_key`。Key 缺失时会使用免费粗估和直距兜底。作为锚点的地址缺失/定位失败返回空 `results` 和 `blockingIssue`，绝不改用无关候选；非锚点的另一地址失败只进 `warnings`，锚点路线/直距仍可返回。默认免费路径里 OSRM 不可用但目标与候选已经定位时，不阻断：保留直距、`distanceFallback:true` 和 `routeEstimationError` 提示，按直距参与排序；只有连直距都取不到才设为 `commute_unavailable`。`commuteReport` 区分 `configured`、`estimated`、`anchor`、两端地址、`originError/destinationError`、`distanceAvailable`、`routeEstimationError`、`distanceFallback`、warnings 和 `checked`；`commuteText` 只汇总确实返回的分钟数/直距并保留“估算”“不是通勤时间”等说明。

## 维护提示

- 来源解析器在 `lib/sources.js`；页面改版时先用真实 HTML 更新样例与解析测试。
- 条件和过滤在 `lib/criteria.js`、`lib/scoring.js`；排序公开字段白名单在 `publicRank`；免费粗估在 `lib/free-commute.js`，高德核验在 `lib/amap.js`。
- 会话状态与流水线在 `lib/service.js`（含 P0 阻断、附件保存与 `previewPath/previewMarkdown` 生成），工具 schema 和图片内容块在 `lib/tools.js`（`hostImagePathFor` 读取 `ctx.attachments.imageHostPath`），卡片/标签/覆盖摘要在 `lib/render.js`。
- 运行测试：`node tests/core.test.js`。本地无网络也可跑；真实来源访问是显式集成冒烟时手工执行的。
