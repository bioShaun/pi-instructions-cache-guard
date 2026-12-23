# pi-instructions-cache-guard

Pi 扩展。默认启用 **Anthropic 粘性会话**（为 `anthropic-messages` 请求注入稳定的 `metadata.user_id`）；另提供一个**默认关闭**的 GPT-6.2+ `instructions` 拦截开关，用于尚未修复的 Responses 网关。

> **默认行为**：开箱即用只做 Anthropic 粘性会话，不改动 OpenAI 系请求。`instructions` 拦截默认关闭（`PICG_FILL_PROVIDERS=none`），需要兼容旧网关时再显式开启。

> **上游状态（2026-12-23）**：sub2api v0.2.30 已修复 `instructions` 注入问题。直连网关、省略顶层 `instructions` 实测（[Wei-Shaw/sub2api#8930](https://github.com/Wei-Shaw/sub2api/issues/8930#issuecomment-7972211435)）：首条 `developer` 消息时第 2/3 次请求命中 4,352 / 4,700 tok（92.6%），首条 `system` 消息时命中 3,840 / 4,026 tok（95.4%），短请求不再注入约 5.4k 默认指令。因此 instructions 拦截已默认关闭；直接移除扩展会同时去掉 Anthropic 粘性会话（`metadata.user_id`）注入，仍依赖它的话不要移除，保持默认或显式设 `PICG_FILL_PROVIDERS=none` 即可只关掉 instructions 拦截。旧版 sub2api 及其他仍会注入 `instructions` 的网关，可设 `PICG_FILL_PROVIDERS=openai`（或自定义 provider 名）开启拦截。

## 功能一览

| 功能 | 默认 | 作用 | 配置开关 |
|---|---|---|---|
| Anthropic 粘性会话 | 开启 | 注入稳定 `metadata.user_id`，把整条会话锁定到同一上游账号 | `PICG_ANTHROPIC_PROVIDERS` |
| instructions 拦截 | 关闭 | 阻止未修复网关注入默认 Codex 指令，保住 GPT-6.2+ 的 prompt cache | `PICG_FILL_PROVIDERS` |

## 安装

作为 Pi 包从 GitHub 安装（推荐）：

```bash
pi install git:github.com/bioShaun/pi-instructions-cache-guard
```

升级到最新提交：

```bash
pi update --extensions
```

用 `pi list` 确认已安装，`pi remove git:github.com/bioShaun/pi-instructions-cache-guard` 可移除。安装后无需重启，`/reload` 即可生效。

直接从源码开发时，也可以把本地目录当作包安装（该方式不会自动跟随 GitHub 的更新）：

```bash
git clone git@github.com:bioShaun/pi-instructions-cache-guard.git
pi install ./pi-instructions-cache-guard
```

## 配置

开箱即用；全部配置通过环境变量提供，每次请求都会重新读取，改完不必重启 Pi。

### Anthropic 粘性会话

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PICG_ANTHROPIC_PROVIDERS` | `*` | 对 `anthropic-messages` 请求生效的 provider 白名单；`*` 表示全部，逗号分隔，`none` 禁用 |
| `PICG_ANTHROPIC_DEVICE_ID` | 主机名 sha256 | 构造 Anthropic `metadata.user_id` 所用的 64 位设备标识 |

### instructions 拦截

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PICG_FILL_PROVIDERS` | `none` | 生效的 provider 白名单；默认关闭，兼容旧网关时设为 `openai`（或逗号分隔的自定义 provider） |
| `PICG_FILL` | `.` | 写入 `instructions` 的哨兵文本 |
| `PICG_MODELS` | `^gpt-(\d+)(?:\.(\d+))?` | 从模型 id 提取主/次版本号的正则 |
| `PICG_MIN_VERSION` | `6.2` | 生效的最低模型版本 |

### 日志与展示

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PICG_LOG` | `~/.pi/agent/logs/instructions-cache-guard.jsonl` | 日志路径；设为 `off` 关闭 |
| `PICG_DISPLAY` | `both` | 展示方式：`status`（footer）/`widget`（编辑器上方）/`both`/`notify`（弹通知）/`off` |
| `PICG_WIDGET_TTL` | `10000` | widget 自动消失的毫秒数，`0` 表示常驻 |
| `PICG_STATUS` | `on` | 设为 `off` 等同于 `PICG_DISPLAY=off`（旧名字，保留兼容） |
| `PICG_DEBUG` | `0` | 设为 `1` 时把每次 UI 调用结果写进日志（`kind:"ui"`），排查状态行不显示 |

### 旧环境变量兼容

早期单文件版本使用的 `PI_TCUNI_FILL_PROVIDERS` / `PI_TCUNI_FILL` / `PI_TCUNI_FILL_MODELS` / `PI_TCUNI_FILL_DEBUG` 仍被识别，便于平滑迁移；新配置请使用 `PICG_*`。

## Anthropic 粘性会话（兼容 `sub2api` `v0.2.27`）

在 `sub2api v0.2.27` 的 `/v1/messages` 调度中，`GenerateSessionHash` **不读取 `x-session-id` 请求头**，而是按 `metadata.user_id` → 带 `cache_control: {type: "ephemeral"}` 的消息文本 → `system` 顺序计算粘性哈希。Pi 在插入 `user` 消息或扩展 `custom_message` 时，末条消息带文本且挂有 `cache_control`，会导致哈希临时切到另一账号并引发整段缓存重建。

当请求满足 `ctx.model.api === "anthropic-messages"`、命中 `PICG_ANTHROPIC_PROVIDERS`、且未自带 `metadata.user_id` 时，本扩展根据当前 `sessionId` 注入稳定的 `metadata.user_id`（UUID 会话使用 `user_<64hex>_account__session_<uuid>`，其余回退为 JSON 格式），使整条会话稳定锁定同一上游账号。请求已带 `metadata.user_id` 时不覆盖；缺少 `sessionId` 时跳过。

该功能默认对所有 `anthropic-messages` provider 生效，无需额外配置。只对特定 provider 生效或临时禁用：

```bash
export PICG_ANTHROPIC_PROVIDERS=tcuni-claude,anthropic
export PICG_ANTHROPIC_PROVIDERS=none
```

## instructions 拦截（可选，GPT-6.2+）

该功能默认关闭，以下内容仅在设置 `PICG_FILL_PROVIDERS` 后生效。

### 问题

以下行为针对未修复的网关（如 sub2api < v0.2.30）。从 GPT-6.2 起，Responses 请求的顶层 `instructions` **不参与 prompt cache**。Pi 的 `openai-responses` 实现本来就不发这个字段（系统提示词放在 `input` 首条 `developer` 消息里，可正常缓存），于是中间层的网关就能把一份本来可缓存的请求变成不可缓存：

```
  Pi
   │  input[0]  developer 系统提示词  ~4.8k tok   ← 第 2 轮起命中缓存
   │  input[1..] 对话历史 + 工具定义              ← 同上，属于缓存前缀
   │  instructions       （Pi 不发这个字段）
   ▼
  网关（例：sub2api）：instructions 去除空白后为空 → 注入默认 Codex 指令
   │
   │  instructions  默认 Codex 指令  ~5.4k tok    ← GPT-6.2 不缓存，每轮全价
   ▼
  OpenAI Responses
```

于是每一轮请求的账单结构变成这样（数值取自探测脚本）：

```
# 第 2 轮起，单位 tok
启用前   input  4,839（已缓存）+ instructions  5,409（不缓存）= 10,248 新输入
启用后   input  4,839（已缓存）+ instructions      1（不缓存）=  4,840 新输入
```

被注入的内容每轮都按未缓存输入计费。同一个 Pi 会话（`gpt-6.2-sol`，同一句提示词）实测：

| | `usage.input_tokens` |
|---|---|
| 禁用拦截（网关注入生效） | 10,791 |
| 启用拦截 | 5,382 |

差值 5,409 token 即被挡掉的默认 Codex 指令；探测脚本里同一组对照为 10,247 → 4,839。

### 做法

在 `before_provider_request` 钩子里改请求体 —— 这是 Pi 序列化完成、即将发出前唯一能碰到 `instructions` 的位置：

```
每次 provider 请求（before_provider_request）
   │
   ▼
三个条件全部满足才动手：
   ├── provider 在白名单里（默认 none，需显式开启）
   ├── 模型版本 >= 6.2
   └── instructions 去空白后为空
   │
   ├── 不满足 ──▶ 请求原样发出，一个字节都不改
   └── 满足   ──▶ instructions = "." 后发出
```

请求体上的实际变化只有一行：

```
# 改写前
{ "input": [developer, user, ...], "tools": [...] }  ← 没有 instructions 字段

# 改写后
{ "input": [developer, user, ...], "tools": [...] }  ← 原样，缓存前缀不变
+ "instructions": "."                                ← 新增，仅此一处
```

为什么填 `.`，而不是把系统提示词“顺手续上”：

| 写入 `instructions` 的值 | 网关行为 | GPT-6.2 上的代价 |
|---|---|---|
| 字段缺失 | 注入 5.4k 默认 Codex 指令 | 注入内容每轮按新输入计费 |
| `""` 或 `"   "` | 仍然注入（trim 后为空） | 同上 |
| `"."` | 不注入 | 只有 1 token 不缓存 |
| 完整系统提示词 | 不注入 | 提示词本体永不缓存，比现状更贵 |

所以扩展只做两件事：让字段非空以阻止注入，且保证没有任何真实内容进入这个不缓存的字段。系统提示词继续留在 `input` 里，缓存前缀一个字都不变。

6.2 以前该字段可正常缓存，因此开启拦截后只处理 `>= 6.2` 的模型。

### 开启方式

```bash
# 默认 provider 名为 openai 时
export PICG_FILL_PROVIDERS=openai

# 网关配置为自定义 provider 名时（需显式列出）
export PICG_FILL_PROVIDERS=tcuni,tcuni-luna
```

## 看效果

1. **状态行**：每次被本扩展接管的请求结束后显示一行摘要，例如粘性会话注入时为 `guard sticky · in 4.8k · cache 11.0k (69%)`，已有 `user_id` 时为 `guard kept`。开启 instructions 拦截后：`fill` 表示拦截生效，`skip` 表示模型版本未达阈值，`kept` 表示字段本来就有内容。未命中任何功能的请求不显示状态行，也不写用量记录。

   默认同时写 footer 状态和编辑器上方的 widget。之所以要两份：装了自定义 footer 扩展（例如 `pi-grok-theme`）后，footer 会按优先级丢弃第三方状态，终端不宽时这一行经常被先挤掉；widget 不在 footer 里，不受影响。widget 默认 10 秒后自动消失，`PICG_WIDGET_TTL=0` 可让它常驻，`PICG_DISPLAY=status` 则回到只写 footer。
2. **`/instructions-guard`**：汇总日志中各类请求的次数、输入均值，并把命中率拆成「有缓存可读」与「首轮无缓存」两组——单轮请求没有缓存可读，混在一起算平均值会失真：

   ```
   instructions-cache-guard：共 3 次请求
     已注入粘性会话（anthropic-sticky）：2 次，输入均值 1.0k
       有缓存可读：1 次，命中率 62%（缓存 3.3k / 输入 2.0k）
       首轮无缓存：1 次（无缓存可读，命中率按 0 计，故不计入上面的命中率）
     已有 user_id（anthropic-kept）：1 次，输入均值 -
     日志：/home/tcuni-claw/.pi/agent/logs/instructions-cache-guard.jsonl
   ```
3. **`/instructions-guard clear`**：清空日志重新统计。
4. **JSONL 日志**：每行一条记录，`kind: "request"` 记录请求动作（以及 instructions 拦截前的字段状态），`kind: "usage"` 记录该次请求的 `input` / `cacheRead` / `cacheWrite`，可直接对比启用前后的差异。

日志示例（默认的粘性会话）：

```json
{"ts":"2026-12-23T02:10:00.000Z","kind":"request","provider":"tcuni-claude","model":"claude-sonnet-5-5","action":"anthropic-sticky","sessionId":"01a2452c-6b75-75ec-8ec5-5af0040e87c3"}
{"ts":"2026-12-23T02:10:04.000Z","kind":"usage","provider":"tcuni-claude","model":"claude-sonnet-5-5","action":"anthropic-sticky","input":2048,"output":120,"cacheRead":3328,"cacheWrite":0,"cacheHitRate":"62%"}
```

开启 instructions 拦截后，请求记录会带上 `action`（`fill` / `skip-filled` / `skip-version`）、`instructionsBefore`（注入前的字段值）、`fill`（实际写入的哨兵）与 `inputItems`：

```json
{"ts":"2026-11-19T02:10:00.000Z","kind":"request","provider":"openai","model":"gpt-6.2-sol","action":"fill","instructionsBefore":null,"fill":".","inputItems":3}
{"ts":"2026-11-19T02:10:04.000Z","kind":"usage","provider":"openai","model":"gpt-6.2-sol","action":"fill","input":4839,"output":120,"cacheRead":11008,"cacheWrite":0,"cacheHitRate":"69%"}
```

## 边界

- 只改请求体里的字段（`metadata.user_id` 或 `instructions`），不修改 `node_modules`、不 patch Pi。
- instructions 拦截不解决网关自身行为：若某个网关在 `instructions` 非空时仍注入，本扩展无效。
- 不解决上游缓存不稳定：`gpt-6.2` 出现过同一会话后续轮次 `cached_tokens` 归零的情况，与注入无关。
- 开启 instructions 拦截后，模型行为以 Pi 的系统提示词为准；需要对照时设 `PICG_FILL_PROVIDERS=none` 跑同一任务。

## 测试

```bash
node --test
```

15 个用例覆盖版本判定、空白判定（与网关的 trim 语义一致）、配置兼容与默认关闭、注入拦截、日志与展示、统计汇总、关闭日志、命令输出与清空，以及 Anthropic 粘性会话的 user_id 构造、provider 过滤与注入行为。
