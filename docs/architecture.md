# Evidence QA 架构与开发文档

- 版本：v1.0
- 日期：2026-12-28
- 定位：个人学习项目，循证医学文献问答（OpenEvidence 缩微版），不商业化
- 栈：React（Next.js）+ NestJS + PostgreSQL/pgvector + AI SDK，全 TypeScript

---

## 0. 项目定位与范围

**做什么**：输入中文或英文临床问题，从开放许可文献库（PubMed 摘要 / PMC OA 全文）混合检索，流式生成回答，每条结论带可校验的 `[n]` 引用，可点开看证据卡片，并带研究类型标签。

**明确不做**（避免范围蔓延）：
- 登录 / 多租户 / 计费 / 广告 / EHR 集成
- 多 Agent 编排、LangGraph、Mastra
- 模型训练、微调
- 全文抓取 NEJM / JAMA / UpToDate 等付费内容

**数据合规（硬约束）**：

| 来源 | 用途 | 限制 |
|---|---|---|
| PubMed E-utilities（esearch / efetch） | 题录 + 摘要（主数据源） | 无 key 3 req/s，有 key 10 req/s；必须带 tool/email |
| PMC OA Subset | 开放获取全文（二期替换摘要） | 仅 OA 许可文献 |
| Europe PMC | 检索/全文/引用关系补充 | 同上，遵守许可 |
| ClinicalTrials.gov / openFDA | 可选试验信息、药品标签 | 公共领域 |

> 首期只拉 5,000–20,000 篇单专科文献（如 2 型糖尿病或心血管），不碰全库 3,800 万篇。

---

## 1. 总体架构

```mermaid
flowchart LR
  subgraph Browser
    U[React UI<br/>Next.js App Router]
  end
  subgraph Web["apps/web (Next.js BFF)"]
    RSC[RSC 页面/布局]
    RT[Route Handler<br/>/api/* 透传 + key 不下发]
  end
  subgraph API["apps/api (NestJS + Fastify)"]
    C[chat 模块]
    L[library 模块]
    I[ingest 模块]
    E[eval 模块]
  end
  subgraph Worker["apps/worker (BullMQ)"]
    W1[fetch / parse / chunk]
    W2[embed]
  end
  subgraph Data
    PG[(PostgreSQL 18<br/>业务 + pgvector + tsvector)]
    RD[(Redis<br/>队列 + 短期缓冲)]
    S3[(MinIO<br/>原始 XML)]
  end
  EXT1[LLM API]
  EXT2[Embedding API]
  EXT3[Rerank API]
  SRC[PubMed / PMC / Europe PMC]

  U --> RT --> C & L & I & E
  U --> RSC
  C --> PG & EXT1 & EXT2 & EXT3
  W1 --> SRC & S3 & PG
  W2 --> EXT2 & PG
  I --> RD
  E --> PG
  C -. optional .-> RD
```

**组件职责**

| 组件 | 职责 |
|---|---|
| `apps/web` | Next.js 16 App Router；RSC 做布局与首屏；`/api/chat` 等 BFF 路由把请求透传给 `apps/api`，**模型 key、内部地址只留在服务端**；交互页全部 Client Component |
| `apps/api` | NestJS 11 + Fastify；模块化单体，4 个模块（chat / library / ingest / eval）各自分层；SSE 输出 |
| `apps/worker` | BullMQ 消费者，复用 `packages/pipeline`；负责入库与版本化回填 |
| `packages/domain` | 纯 TS 领域逻辑：`chunker`、`rrf`、`citation-guard`、Port 接口（零框架依赖） |
| 存储 | PG 是唯一真相源；Redis 只做队列/缓存/SSE 缓冲；MinIO 存原始 XML 用于重放 |

---

## 2. 技术选型

| 位置 | 选型 | 理由 |
|---|---|---|
| 前端框架 | Next.js 16（App Router）+ React 19 + TS strict | RSC 首屏 + 客户端流式对话；`@ai-sdk/react` 的 `useChat` 零适配 |
| UI | Tailwind v4 + shadcn/ui（Radix） | 组件源码可控，CitationChip、证据抽屉需深度定制 |
| 前端状态 | `useChat`（流式消息）+ TanStack Query（服务端数据）+ Zustand（仅 UI 状态） | **messages 唯一来源是 useChat**，不复制进 store |
| 后端框架 | NestJS 11 + `@nestjs/platform-fastify` | 模块、DI、拦截器强制分层 |
| Agent/流式调用 | Vercel AI SDK（v7 系列）；`streamText` / `generateObject` / `useChat` | 只用稳定核心 API；以实际安装版本 API 为准 |
| 契约 | `packages/contracts` Zod → OpenAPI → 前端 `openapi-fetch` | 前后端类型不漂移 |
| 数据库 | PostgreSQL 18 + pgvector + pg_trgm；Drizzle ORM + drizzle-kit | 业务、向量、全文、评测同库同事务 |
| 队列 | BullMQ（Redis 7） | 入库重试、摘要压缩任务 |
| 原始文件 | MinIO（S3 兼容） | 存原始 XML，sha256 命名，可重放 |
| 模型 | 公有云 API（OpenAI 兼容接口）；embedding `bge-m3`（1024 维）；rerank `bge-reranker-v2-m3` | 可插拔 provider；embedding/rerank 用推理 API 即可 |
| 观测 | Langfuse（自托管可选）+ pino 结构化日志 | 每请求一个 trace |
| 测试 | Vitest（domain 单测）+ Testing Library + Playwright 冒烟 | 领域纯函数是质量底线 |

---

## 3. Monorepo 结构

```
evidence-qa/
├─ apps/
│  ├─ web/                    Next.js 16
│  │  ├─ app/
│  │  │  ├─ (chat)/[conversationId]/
│  │  │  ├─ library/
│  │  │  ├─ evals/
│  │  │  └─ api/chat/route.ts        # BFF 透传
│  │  ├─ features/
│  │  │  ├─ chat/             ChatPanel / MessageList / Composer / GuardSummary
│  │  │  ├─ citations/        CitationChip / EvidenceDrawer / StudyTypeBadge
│  │  │  ├─ library/          DocumentTable / FilterBar
│  │  │  └─ evals/            EvalRunTable
│  │  └─ lib/                 api.ts (openapi-fetch) / sse.ts / utils.ts
│  ├─ api/                    NestJS
│  │  └─ src/
│  │     ├─ modules/
│  │     │  ├─ chat/          controller / use-cases / module / dto
│  │     │  ├─ library/
│  │     │  ├─ ingest/
│  │     │  └─ eval/
│  │     ├─ infra/            db(drizzle) / llm / queue / storage / telemetry
│  │     └─ main.ts
│  └─ worker/                 BullMQ 入口，复用 packages/pipeline
├─ packages/
│  ├─ domain/                 纯 TS：chunker, rrf, citation-guard, ports
│  ├─ contracts/              Zod schema + OpenAPI 生成
│  ├─ db/                     Drizzle schema + migrations + repositories
│  ├─ llm/                    AI SDK providers + prompts（带版本号）
│  ├─ pipeline/               fetch → parse → chunk → embed
│  └─ eval/                   golden set + metrics + report
├─ docker-compose.yml
├─ pnpm-workspace.yaml
└─ package.json
```

**分层铁律（NestJS）**

- `controller`：只做入参校验（Zod pipe）、SSE 写入、状态码，一行业务不写。
- `use-case`：一个文件一个用例，负责事务与编排，注入的是 Port 接口。
- `domain`：纯函数 + Port 接口（`RetrieverPort`、`RerankerPort`、`GeneratorPort`、`ConversationRepo` 等），**不 import 任何框架、数据库、AI SDK**。
- `infra`：实现 Port，通过 Nest DI token 注入。
- 跨模块只能调用对方导出的 use-case，**禁止直接注入别模块的 repository**。
- ESLint 边界规则：feature 之间禁止深引；`packages/domain` 禁止依赖 `@nestjs/*`、`drizzle-orm`、`ai`。

---

## 4. 数据模型

### 4.1 完整 DDL（基准）

```sql
create extension if not exists vector;
create extension if not exists pg_trgm;

-- ---------- 文献库 ----------
create table documents (
  id           bigserial primary key,
  pmid         text unique,
  pmcid        text,
  doi          text,
  title        text not null,
  journal      text,
  pub_year     int,
  study_type   text,          -- rct | meta_analysis | cohort | guideline | case_report | other
  abstract     text not null,
  url          text,
  license      text,
  source       text not null default 'pubmed',
  created_at   timestamptz not null default now()
);

create table chunks (
  id              bigserial primary key,
  document_id     bigint not null references documents(id) on delete cascade,
  idx             int not null,
  section         text,       -- BACKGROUND | METHODS | RESULTS | CONCLUSIONS | ABSTRACT
  text            text not null,
  token_count     int,
  embedding       vector(1024),
  embedding_model text not null,
  chunk_version   int not null default 1,
  tsv             tsvector generated always as (to_tsvector('english', text)) stored,
  created_at      timestamptz not null default now(),
  unique (document_id, chunk_version, idx)
);
create index chunks_embedding_hnsw on chunks using hnsw (embedding vector_cosine_ops) with (m = 16, ef_construction = 64);
create index chunks_tsv_gin on chunks using gin (tsv);
create index chunks_doc_version on chunks (document_id, chunk_version);

-- ---------- 入库 ----------
create table ingest_runs (
  id           bigserial primary key,
  source       text not null,
  query        text,
  target_count int,
  status       text not null default 'running',   -- running | completed | failed | canceled
  stats        jsonb not null default '{}',
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

create table ingest_items (
  id          bigserial primary key,
  run_id      bigint references ingest_runs(id) on delete cascade,
  pmid        text not null,
  status      text not null default 'pending'
              check (status in ('pending','fetched','parsed','chunked','embedded','failed','skipped')),
  attempts    int not null default 0,
  last_error  text,
  raw_sha256  text,
  updated_at  timestamptz not null default now(),
  unique (run_id, pmid)
);

-- ---------- 会话（详见第 5 章） ----------
create table conversations (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 text not null default 'local',
  title                   text not null default '新对话',
  summary                 text,
  summary_upto_message_id bigint,
  last_message_at         timestamptz not null default now(),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index conversations_user_recent on conversations (user_id, last_message_at desc);

create table messages (
  id              bigserial primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  role            text not null check (role in ('user','assistant','system')),
  content         text not null default '',
  status          text not null default 'completed'
                  check (status in ('streaming','completed','aborted','error')),
  citations       jsonb not null default '[]',
  meta            jsonb not null default '{}',
  token_count     int,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index messages_conversation_id_id on messages (conversation_id, id);

-- ---------- 评测与用量 ----------
create table eval_runs (
  id          bigserial primary key,
  tag         text,
  git_sha     text,
  config      jsonb not null default '{}',      -- promptVersion, model, topK, rerankModel...
  metrics     jsonb not null default '{}',
  created_at  timestamptz not null default now()
);

create table eval_results (
  id          bigserial primary key,
  run_id      bigint not null references eval_runs(id) on delete cascade,
  question_id text not null,
  question    text not null,
  gold_pmids  text[] not null default '{}',
  retrieved   jsonb not null default '[]',
  answer      text,
  cited       jsonb not null default '[]',
  recall_at_8 numeric(5,4),
  citation_support_rate numeric(5,4),
  faithfulness numeric(5,4),
  details     jsonb not null default '{}'
);

create table usage_events (
  id            bigserial primary key,
  kind          text not null,      -- chat | rewrite | judge | embed | rerank
  model         text,
  input_tokens  int,
  output_tokens int,
  cost_usd      numeric(10,6),
  message_id    bigint,
  created_at    timestamptz not null default now()
);
```

### 4.2 设计说明

- **chunks 是版本化的**：`chunk_version` + `embedding_model` 共同界定"当前生效集合"。线上查询必须带上这两个过滤条件。换切块策略或 embedding 模型时**新版本旁路写入**，数量/抽样校验通过后切换生效版本，**严禁原地 update**。
- **HNSW vs IVFFlat**：数据量 < 百万级、增量写入频繁，选 `hnsw`；查询时按需 `set hnsw.ef_search = 100`。`ivfflat` 需要预训练且对增量不友好，不选。
- **全文索引**：`tsv` 用 generated column + GIN，英文语料，`english` 配置。
- **citations 存 jsonb**：展示够用；若以后要"某文献被引频次"统计，再拆 `message_citations(message_id, n, pmid, verified)` 旁路写入，不做提前设计。
- **messages 不存整段 JSON 历史**：每条消息一行，流式期间可更新，支持游标分页与独立审计。

---

## 5. 会话与历史存储设计（已定稿）

**结论：Postgres 是唯一真相源；Redis 只做临时缓冲与缓存，丢了不影响正确性。**

### 5.1 流式写入时序

```
1. 用户发消息
   → insert messages(role='user') → 更新 conversations.last_message_at
2. 开始生成
   → insert messages(role='assistant', status='streaming') 拿到 assistantMessageId
3. 流式期间
   → 内存累积 content，每 500ms～1s 节流 update 一次 content（不逐 token 写库）
4. 结束（正常 / abort / error）
   → 一次性写入终态：content 完整文本、status、citations、meta（model/promptVersion/latency/traceId/usage）
5. 服务启动
   → 把所有 status='streaming' 的残留行改为 'aborted'，保留已写入片段
```

- 前端在流开始事件里拿到 `assistantMessageId`，刷新页面后能定位到中断消息。
- 终态判定：`finishReason` 正常 → `completed`；`AbortError` → `aborted`；其他异常 → `error` 并在 `meta.error` 记录摘要。

### 5.2 上下文加载规则

发送给模型的历史**不是全量**，而是：

```
system prompt（固定）
+ conversations.summary（若有）
+ id > conversations.summary_upto_message_id 的最近消息，逆序取到 ~4k token 预算为止
+ 本轮证据块 + 本轮用户问题
```

- 当前用户问题不重复进历史段。
- 只取 `status='completed'` 的 assistant 消息；`aborted` 的仅保留用户可见的完整文本，不进入上下文（可配置保留）。

### 5.3 滚动摘要

- **触发**：距离 `summary_upto_message_id` 之后的新消息数 ≥ 20 条，或估算 token ≥ 6k 时，投递 BullMQ 任务（会话级去重锁）。
- **动作**：输入 = 旧 summary + 本轮待压缩的旧消息；`generateObject` 输出 `{ summary: string, keyFacts: string[] }`；更新 `conversations.summary`、推进 `summary_upto_message_id`。
- **约束**：只维护摘要指针，**不删除、不改写原始 messages**；原文始终可通过接口回看。

### 5.4 Redis 的三个用途（可选，MVP 可省略）

| 用途 | Key | TTL |
|---|---|---|
| SSE 断线补发缓冲 | `sse:conv:{id}:buf` | 5 min |
| 最近 N 轮消息读缓存 | `conv:{id}:tail` | 10 min（write-through，写消息时删） |
| 会话级生成锁 / 摘要锁 | `lock:conv:{id}` | 60 s |

这些全都有"丢了也能从 PG 恢复"的性质。

### 5.5 前端历史

- 会话列表：`GET /api/conversations?cursor=<last_message_at,id>` cursor 分页。
- 打开会话：`GET /api/conversations/:id/messages?limit=50` 作为 `useChat` 的 `initialMessages`。
- `status='streaming'` 的消息在前端显示"上次生成中断"标记，不自动续流。
- **不以 localStorage 作为历史真相源**；localStorage 只存当前会话 id 之类的 UI 偏好。

---

## 6. 在线问答链路 `POST /api/chat`

### 6.1 流程

```mermaid
sequenceDiagram
  participant B as Browser(useChat)
  participant W as Next BFF
  participant A as NestJS chat
  participant P as PostgreSQL
  participant L as LLM/Embed/Rerank

  B->>W: POST /api/chat {conversationId?, message}
  W->>A: 透传（转发 UI Message Stream）
  A->>P: 取会话摘要 + 最近消息，写 user/assistant 行
  A->>L: generateObject 查询改写
  A->>L: embedding(enQuery)
  A->>P: 向量 top50 + BM25 top50
  A->>A: RRF(k=60) → 30 → rerank → 8（按 document 去重）
  A->>L: streamText(prompt + 证据块)
  A-->>B: 流式 tokens
  A->>L: CitationGuard: 正则越界检查 + LLM 裁判逐条判断
  A-->>B: data-citations / data-guard-summary / finish
  A->>P: 落库终态 + usage_events + trace
```

### 6.2 各步参数

1. **查询改写** `generateObject`，schema：
   ```ts
   { enQuery: string, meshTerms: string[], pico?: { p: string; i: string; c: string; o: string } }
   ```
   失败（超时/校验不过）时降级为原文直接检索，不阻塞主链路。改写输入包含最近 2–3 轮用户问题以消解指代。
2. **混合检索**：向量 top 50（`hnsw.ef_search=100`）+ BM25 top 50（`websearch_to_tsquery`），均过滤 `chunk_version = ACTIVE_CHUNK_VERSION and embedding_model = ACTIVE_EMBEDDING_MODEL`。

   ```sql
   -- 向量召回
   select c.id, c.document_id, c.text, 1 - (c.embedding <=> $1) as score
   from chunks c
   where c.chunk_version = $2 and c.embedding_model = $3
   order by c.embedding <=> $1
   limit 50;

   -- 全文召回
   select c.id, c.document_id, c.text,
          ts_rank_cd(c.tsv, websearch_to_tsquery('english', $1)) as score
   from chunks c
   where c.chunk_version = $2 and c.embedding_model = $3
     and c.tsv @@ websearch_to_tsquery('english', $1)
   order by score desc
   limit 50;
   ```
3. **RRF 融合**：`rrf(d) = Σ_list 1 / (60 + rank_list(d))`，取 top 30。domain 层纯函数 `rrf(lists, k=60)`。
4. **Rerank**：30 条送 rerank 模型，取 top 8；按 `document_id` 去重（同一文献保留最高分 chunk，或最多 2 个 chunk）；分数低于阈值的丢弃，若全部低于阈值按"证据不足"处理。
5. **证据块组装**：编号 1..N，每条包含 `[n] pmid | 期刊 | 年份 | 研究类型 | 标题` + 摘录正文（截断到 ~512 token/条）。
6. **生成**：`streamText`，prompt 版本号 `PROMPT_VERSION` 写进 `meta`。
7. **CitationGuard**（domain 层 `citationGuard`）：
   - 第一级（确定性）：正则 `\[(\d+)\]`；编号不在 `1..N` 的直接从文本删除，记录 `removed: number[]`；markdown 中无对应证据的裸 PMID 不允许出现。
   - 第二级（LLM 裁判）：对每个有效 `[n]`，取所在句子 + 对应 snippet，`generateObject` 输出 `{ verdict: 'supported' | 'partial' | 'unsupported', reason: string }`。
   - 写回 citations：`[{ n, pmid, title, journal, year, studyType, snippet, url, verdict, verified }]`；`verified = verdict === 'supported'`。
   - 下发 `data-guard-summary: { total, passed, removed }`。

Cost 控制：裁判一次请求批量判断全部引用（一个 JSON 数组），不要每条一请求。

### 6.3 Prompt（`packages/llm/prompts/qa-v1.ts`）

System（要点，完整文本入库管理）：

- 仅依据提供的证据块回答；证据不足时明确说"现有证据不足以回答该问题"，不要脑补。
- 每个结论句末尾标 `[n]`，n 必须来自证据编号；禁止编造文献、PMID、剂量数字。
- 优先给结论与证据等级差异，再给适用人群/局限；默认中文，用户英文提问则英文。
- 不给出个体化医疗决策，末尾固定免责声明（由前端渲染，不在正文重复）。

User：`问题：{question}\n\n证据：\n[1] ...\n[2] ...`

### 6.4 SSE 协议与生命周期

- 采用 AI SDK UI Message Stream 格式，Next BFF 原样透传，**不自定义 SSE 事件格式**；自定义数据用 `data-*` part（`data-citations`、`data-guard-summary`、`data-message-id`）。
- 心跳：每 15s 发 SSE 注释行 `: ping\n\n`；Nginx/Caddy 反代需关闭 `proxy_buffering`。
- 取消：监听连接关闭（`req.raw.on('close')` / Fastify `reply.raw.on('close')`），触发 `AbortController.abort()`，同时取消上游 LLM 与裁判请求，消息落 `aborted`。**不做取消会白烧 token。**
- 请求中途客户端断开但 buffer 启用时，Redis 存最近事件，`Last-Event-ID` 支持 5 分钟内补发（可选，W4 之后）。
- 同一会话同一时刻只允许一个进行中的生成（会话级锁），重复请求返回 409。

---

## 7. 离线入库管线

### 7.1 流程

```
ingest_runs 创建 → BullMQ 任务
  pending → fetched → parsed → chunked → embedded
                 ↘ failed（attempts 上限 5，指数退避）
```

- 拉取：PubMed `esearch` 拿 PMID 列表（单专科检索式，5k–20k 条）；`efetch` 拿 XML。
- 限速：NCBI `{ max: 3, duration: 1000 }`（有 API key 提到 10），遵守 `Retry-After`。
- 原始 XML 按 `sha256` 存 MinIO（`xml/{pmid}/{sha256}.xml`），`ingest_items.raw_sha256` 记录，可重放。
- 解析：提取题录 + 摘要 + 结构化摘要小节（BACKGROUND/METHODS/RESULTS/CONCLUSIONS）+ 出版类型 → 推断 `study_type`。
- 切块：按摘要小节切，**不要按固定字符盲切**；单节超长（> 400 token）再按句子滑窗 350/50 overlap；每块保留 section 元数据。
- Embedding：批量 64 条/请求，失败重试；写入 `chunks` 时带 `embedding_model`、`chunk_version`。
- 幂等：以 `(pmid, chunk_version)` 判定；重复跑 run 时跳过已完成项，除非 `force=true`。

### 7.2 版本化回填

1. 新版本 `chunk_version = N+1` 旁路写入，查询仍走 `ACTIVE_CHUNK_VERSION`。
2. 校验：新版本 chunk 数与文档数对账；随机抽 20 个检索 case 对比旧版本 rerank top8 是否正常。
3. 切换：更新环境变量 / 配置表 `active_chunk_version`，重启或热刷新；旧版本保留一个迭代周期后再清理。

---

## 8. API 契约

所有接口前缀 `/api`，由 `apps/api` 提供、`apps/web` BFF 透传；`packages/contracts` 用 Zod 定义，生成 OpenAPI，前端 `openapi-fetch` 出类型。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/conversations` | 新建会话 `{ title? }` → `{ id, title, createdAt }` |
| GET | `/conversations?cursor=` | 会话列表，按 `last_message_at desc`，cursor 为 `{lastMessageAt,id}` base64 |
| GET | `/conversations/:id/messages?limit=50&before=` | 历史消息（含 `status`、`citations`） |
| PATCH | `/conversations/:id` | 改标题 `{ title }` |
| DELETE | `/conversations/:id` | 软删或级联删（学习项目直接硬删） |
| POST | `/chat` | `{ conversationId?, message }` → UI Message Stream（SSE） |
| POST | `/chat/:messageId/abort` | 显式取消（可选，主要靠断开连接） |
| GET | `/documents?q=&year=&studyType=&cursor=` | 文献库列表 |
| GET | `/documents/:pmid` | 文献详情（摘要、分节、入库版本） |
| POST | `/ingest/runs` | 本地运维触发入库 `{ source, query, targetCount }`（禁用于生产即可） |
| GET | `/ingest/runs/:id` | 入库进度与统计 |
| POST | `/evals/runs` | 触发一次评测（或由 CLI 直接跑 `packages/eval`） |

**错误格式**（统一拦截器）：

```json
{ "error": { "code": "CONVERSATION_LOCKED", "message": "该会话正在生成中", "requestId": "..." } }
```

`POST /chat` 响应中的自定义 data parts：

```json
{ "type": "data-message-id", "data": { "userMessageId": 101, "assistantMessageId": 102 } }
{ "type": "data-citations", "data": [ { "n": 1, "pmid": "12345678", "title": "...", "journal": "Lancet", "year": 2024, "studyType": "rct", "snippet": "...", "url": "https://pubmed.ncbi.nlm.nih.gov/12345678/", "verdict": "supported", "verified": true } ] }
{ "type": "data-guard-summary", "data": { "total": 6, "passed": 5, "removed": [9] } }
```

---

## 9. 前端架构

### 9.1 页面

- `/` → 重定向到新会话 `/chat`
- `/chat/[conversationId]`：左侧会话列表侧栏（可折叠）、中间消息流、右侧 Evidence 抽屉（默认收起，点 `[n]` 打开）
- `/library`：文献库表格（TanStack Table），按年份/研究类型筛选，点击看详情抽屉
- `/evals`：评测 run 列表与指标对比

### 9.2 目录约定

```
features/chat/
  components/  ChatPanel / MessageList / MessageBubble / Composer / GuardSummary
  hooks/       useChatSession.ts（包一层 useChat，接 initialMessages、data parts）
features/citations/
  components/  CitationChip / EvidenceDrawer / StudyTypeBadge
  hooks/       useCitationStore.ts（选中引用的 UI 状态）
```

- 按 feature 划分，不按 type 划分；`app/` 只放路由和 RSC 外壳；feature 间禁止深引，需要共享的上提到 `components/ui` 或 `lib/`。
- `messages` 唯一来源是 `useChat`；TanStack Query 管会话列表/文献列表；Zustand 只管"抽屉开合、选中引用编号"这类 UI 状态。

### 9.3 流式与引用渲染

1. Markdown 流式渲染（`react-markdown` 或 `streamdown` 类组件），remark 插件把 `[n]` 替换成 `<CitationChip n={n} />`。
2. 引用数据来自 `data-citations` part；为 `undefined` 的编号（流式途中尚未到）渲染为不可点占位。
3. 点击 CitationChip → 打开 EvidenceDrawer，展示标题/期刊/年份/研究类型徽章/摘录/PubMed 外链；`verdict !== 'supported'` 显示警示色。
4. 流结束展示 GuardSummary："引用校验：5 条通过 / 1 条越界已移除"。
5. 会话历史用 `initialMessages` 灌入；`status='streaming'` 且非本次请求产生的消息显示"上次生成中断"。

---

## 10. 可观测性与评测

### 10.1 日志与 Trace

- pino 结构化日志，字段带 `requestId`、`conversationId`、`messageId`。
- 每条 assistant 消息 `meta` 记录：`model / promptVersion / embeddingModel / activeChunkVersion / topK / rerankModel / retrievedCount / guard {passed,removed} / latencyMs{rewrite,retrieve,rerank,generate,guard} / usage`。
- Langfuse trace：`rewrite → retrieve → rerank → generate → guard` 五个 span，prompt/模型版本可关联。
- `usage_events` 记录各环节 token 与成本。

### 10.2 评测

- **黄金集** `packages/eval/golden/*.jsonl`：50 条 `{ id, question, goldPmids: string[] }`，覆盖单药、剂量、对比、指南推荐四类。
- **指标**：
  - `Recall@8`：金标 PMID 被 rerank top8 覆盖的比例（确定性）。
  - `引用越界率`：被删除的无效 `[n]` 数 / 总 `[n]` 数（确定性，越低越好）。
  - `引用支持率`：LLM 裁判 `supported` 占比。
  - `faithfulness`：回答断言被 Evidence 支持的比例（LLM 裁判）。
- 命令：`pnpm eval --tag pr-xxx`，输出 markdown 报告并与 baseline diff。
- **没有评测跑基线之前，不许调切块/rerank/prompt**，否则无法判断改动方向。
- CI：PR 上 `typecheck + lint + domain 单测 + 20 题 smoke`；nightly 跑全量 50 题。

---

## 11. 工程规范与配置

### 11.1 环境变量（启动时 Zod 校验，缺 key 直接 fail fast）

```
DATABASE_URL=postgres://postgres:postgres@localhost:5432/evidence_qa
REDIS_URL=redis://localhost:6379
MINIO_ENDPOINT=localhost:9000
MINIO_ACCESS_KEY / MINIO_SECRET_KEY / MINIO_BUCKET=evidence-raw

LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
EMBEDDING_BASE_URL / EMBEDDING_API_KEY / EMBEDDING_MODEL=bge-m3 / EMBEDDING_DIM=1024
RERANK_BASE_URL / RERANK_API_KEY / RERANK_MODEL=bge-reranker-v2-m3

ACTIVE_CHUNK_VERSION=1
ACTIVE_EMBEDDING_MODEL=bge-m3
PROMPT_VERSION=qa-v1

NCBI_API_KEY / NCBI_EMAIL / NCBI_TOOL=evidence-qa
LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY / LANGFUSE_HOST（可选）
```

### 11.2 docker-compose 服务

| 服务 | 镜像 | 端口 |
|---|---|---|
| postgres | `pgvector/pgvector:pg18`（或可用 pg17 标签） | 5432 |
| redis | `redis:7-alpine` | 6379 |
| minio | `minio/minio` | 9000 / 9001 |
| langfuse（可选 profile） | `langfuse/langfuse` | 3001 |

### 11.3 根目录脚本

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 并行起 web / api / worker |
| `pnpm db:migrate` / `db:generate` | Drizzle 迁移与生成 |
| `pnpm ingest --query "..." --count 5000` | 触发入库 |
| `pnpm eval --tag ...` | 跑评测并出报告 |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` | 质量门禁 |

### 11.4 TS / ESLint / 测试

- 全仓库 `strict: true`，禁 `any`（`no-explicit-any` error）。
- 领域层单测覆盖率目标 100%（chunker / rrf / citation-guard 都是纯函数）。
- 契约类型由 `packages/contracts` 生成，不允许前后端手写重复类型。

---

## 12. 里程碑与验收

| 周 | 产出 | 验收标准 |
|---|---|---|
| **W1** | Monorepo 骨架、compose、schema + 迁移、contracts、入库脚本（fetch/parse/chunk/embed） | `pnpm db:migrate` 成功；5k 篇 PubMed 摘要入库；`select count(*) from chunks where chunk_version=1` 合理；随机抽 1 篇摘要与分节正确 |
| **W2** | `packages/domain` 完整（chunker/rrf/citation-guard）、检索 CLI（混合+RRF+rerank）、eval harness、50 题基线 | 20 个问题肉眼可见正确文献在 top8；`pnpm eval` 产出含 Recall@8 与引用支持率的报告 |
| **W3** | NestJS 四模块、SSE 聊天链路、CitationGuard、会话 CRUD 与消息落库、取消与心跳 | curl 能收到流式 tokens + `data-citations` + `data-guard-summary`；断开连接后上游请求被 abort；streaming 残留重启后变 aborted |
| **W4** | Next.js 聊天页、会话侧栏、CitationChip + Evidence 抽屉、library 页、Playwright 冒烟 | 浏览器提问得到带 `[n]` 的流式回答，点引用开抽屉看到证据卡，刷新后历史完整回放，中断消息有标记 |

---

## 13. 风险与排雷清单

1. **幻觉引用**：不校验不发版。只信证据编号 `[n]`，不信模型吐出的 PMID。
2. **上下文塞太多**：8 条 × ~512 token 足够；30 条反而掉准确率、涨成本。
3. **切块切坏结构**：摘要按小节切，不按字符盲切。
4. **摘要 ≠ 全文**：剂量、亚组这类细节摘要支撑不了，二期引 PMC OA 全文。
5. **SSE 被反代缓冲**：Nginx/Caddy 未关 `proxy_buffering` 会变成"等 30 秒一次性蹦出来"。
6. **流式不取消**：关闭页面仍烧 token；必须接 abort。
7. **原地 update chunks**：换模型/切块策略必须旁路新版本，严禁原地改。
8. **全量历史进 prompt**：必须走 summary + 近期窗口，控制 token 预算。
9. **合规**：只用 OA/摘要数据；页面固定显示"仅供学习研究，不构成医疗建议"。
10. **一次性拉全库**：先单专科 5k–20k，跑通再扩。

---

## 14. 开放项（开发中再定）

- LLM 具体模型选型与备用降级模型（走 `packages/llm` provider 配置，不改业务代码）。
- rerank 分数阈值初始值：先用评测集扫 0.2–0.5 选一个，写进配置。
- 是否 W4 之后接入 PMC OA 全文。
- 是否保留 Redis SSE 重连补发（可选增强）。

---

## 变更记录

- 2026-12-28 v1.0：初版定稿。整合架构、选型、schema、会话存储方案、链路、前端、评测、里程碑。
