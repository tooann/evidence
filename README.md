# Evidence QA

循证医学文献问答（OpenEvidence 缩微版，个人学习项目）。

完整架构与开发规范见 [docs/architecture.md](./docs/architecture.md)。

## 目录

```
apps/
  web/        Next.js 16.5 前端（BFF 透传）
  api/        NestJS 12.7 + Fastify 5
  worker/     BullMQ worker（P3 接入）
packages/
  domain/     纯 TS 领域逻辑（chunker / rrf / citation-guard / ports）
  contracts/  Zod schema + 环境变量约定
  db/         Drizzle schema + migrations
  llm/        LLM / embedding / rerank provider 与 prompts
  pipeline/   入库管线（fetch → parse → chunk → embed）
  eval/       golden set + metrics + report
```

## 本机环境（P0 已核实）

| 项 | 状态 |
|---|---|
| Node / pnpm | 22.22.2 / 11.22.0 |
| PostgreSQL | 19.0，本机服务 `postgresql-x64-19`，`127.0.0.1:5432`，密码见根目录 `.env` |
| 数据库 | `evidence_qa`（已建），`pg_trgm 1.6`、`vector 1.0.0` 已启用 |
| pgvector | 由 pgvector master 源码用 VS2022 BuildTools 编译，产物在 `D:\makuis\pg-ext`（`vector.dll` + `extension/vector.control`、`extension/vector--1.0.0.sql`）。通过 `postgresql.auto.conf` 的 `dynamic_library_path` / `extension_control_path` 加载，未写入 PG 安装目录（因此无需管理员权限） |
| 模型服务 | 硅基流动，均已实测：`BAAI/bge-m3` → 1024 维；`BAAI/bge-reranker-v2-m3` 可用；`deepseek-ai/DeepSeek-V4.1-Flash` 对话可用 |
| 版本锁定 | TypeScript 5.9.3（typescript-eslint 不支持 TS 7）、Next 16.5.3、React 19.3.1、AI SDK 7.1.21、@ai-sdk/react 4.0.217、Nest 12.7.6、Drizzle 0.45.4 / kit 0.31.11、Zod 4.6.7 |

## P0 探针结论（已验证后移除探针代码）

- NestJS 12 + Fastify 5 用 AI SDK 7 的 `createUIMessageStream` + `pipeUIMessageStreamToResponse`
  输出 UI Message Stream（`: stream-open` → `data: {...}` → `data: [DONE]`），支持 `data-*` 自定义 part；
  `keepAliveMs: 15000` 可替代手写 SSE 心跳。
- Next 16 Route Handler 用 `new Response(upstream.body)` 原样透传；**透传请求时带上 `request.signal`**
  即可在浏览器断开时把取消传到 Nest；Nest 侧 `reply.raw.on('close')` 且 `!writableEnded` 判定为客户端断开。
- `@ai-sdk/react` 4 的 `useChat` + `DefaultChatTransport` 可正确增量渲染 text 并收到 `data-message-id` /
  `data-citations` / `data-guard-summary`。
- 注意：Next 16 开发服务默认拦截跨源 dev 资源，浏览器访问请用 `http://localhost:3000`（不要用 127.0.0.1），
  否则 HMR/客户端脚本被拦截导致页面不 hydrate。
- Next 16 构建时会在 `apps/web/AGENTS.md` 生成版本差异提示；P6 写前端前先读
  `apps/web/node_modules/next/dist/docs/` 对应章节。

## 常用命令

```bash
pnpm install
pnpm db:migrate        # 已应用 0000 迁移（9 张表 + HNSW/GIN 索引 + 生成列 tsv）
pnpm typecheck
pnpm lint
pnpm build
pnpm --filter @evidence/api start   # http://localhost:3001/api/health
pnpm --filter @evidence/web dev     # http://localhost:3000
```
