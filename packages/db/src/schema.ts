import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(1024)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    return JSON.parse(value) as number[];
  },
});

const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// ---------- 文献库 ----------

export const documents = pgTable('documents', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  pmid: text('pmid').unique(),
  pmcid: text('pmcid'),
  doi: text('doi'),
  title: text('title').notNull(),
  journal: text('journal'),
  pubYear: integer('pub_year'),
  studyType: text('study_type'), // rct | meta_analysis | cohort | guideline | case_report | other
  abstract: text('abstract').notNull(),
  url: text('url'),
  license: text('license'),
  source: text('source').notNull().default('pubmed'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

export const chunks = pgTable(
  'chunks',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    documentId: bigint('document_id', { mode: 'number' })
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    idx: integer('idx').notNull(),
    section: text('section'), // BACKGROUND | METHODS | RESULTS | CONCLUSIONS | ABSTRACT
    text: text('text').notNull(),
    tokenCount: integer('token_count'),
    embedding: vector1024('embedding'),
    embeddingModel: text('embedding_model').notNull(),
    chunkVersion: integer('chunk_version').notNull().default(1),
    tsv: tsvector('tsv').generatedAlwaysAs(sql`to_tsvector('english', "text")`),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('chunks_doc_version_idx_key').on(table.documentId, table.chunkVersion, table.idx),
    index('chunks_embedding_hnsw').using('hnsw', table.embedding.op('vector_cosine_ops')),
    index('chunks_tsv_gin').using('gin', table.tsv),
    index('chunks_doc_version').on(table.documentId, table.chunkVersion),
  ],
);

// ---------- 入库 ----------

export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    source: text('source').notNull(),
    query: text('query'),
    targetCount: integer('target_count'),
    status: text('status').notNull().default('running'), // running | completed | failed | canceled
    stats: jsonb('stats').notNull().default(sql`'{}'::jsonb`),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    finishedAt: timestamptz('finished_at'),
  },
  (table) => [
    check(
      'ingest_runs_status_check',
      sql`${table.status} in ('running', 'completed', 'failed', 'canceled')`,
    ),
  ],
);

export const ingestItems = pgTable(
  'ingest_items',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    runId: bigint('run_id', { mode: 'number' }).references(() => ingestRuns.id, {
      onDelete: 'cascade',
    }),
    pmid: text('pmid').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    rawSha256: text('raw_sha256'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('ingest_items_run_pmid_key').on(table.runId, table.pmid),
    check(
      'ingest_items_status_check',
      sql`${table.status} in ('pending', 'fetched', 'parsed', 'chunked', 'embedded', 'failed', 'skipped')`,
    ),
  ],
);

// ---------- 会话 ----------

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').notNull().default('local'),
    title: text('title').notNull().default('新对话'),
    summary: text('summary'),
    summaryUptoMessageId: bigint('summary_upto_message_id', { mode: 'number' }),
    lastMessageAt: timestamptz('last_message_at').notNull().defaultNow(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('conversations_user_recent').on(table.userId, table.lastMessageAt.desc()),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull().default(''),
    status: text('status').notNull().default('completed'),
    citations: jsonb('citations').notNull().default(sql`'[]'::jsonb`),
    meta: jsonb('meta').notNull().default(sql`'{}'::jsonb`),
    tokenCount: integer('token_count'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('messages_conversation_id_id').on(table.conversationId, table.id),
    check('messages_role_check', sql`${table.role} in ('user', 'assistant', 'system')`),
    check(
      'messages_status_check',
      sql`${table.status} in ('streaming', 'completed', 'aborted', 'error')`,
    ),
  ],
);

// ---------- 评测与用量 ----------

export const evalRuns = pgTable('eval_runs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  tag: text('tag'),
  gitSha: text('git_sha'),
  config: jsonb('config').notNull().default(sql`'{}'::jsonb`),
  metrics: jsonb('metrics').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

export const evalResults = pgTable('eval_results', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  runId: bigint('run_id', { mode: 'number' })
    .notNull()
    .references(() => evalRuns.id, { onDelete: 'cascade' }),
  questionId: text('question_id').notNull(),
  question: text('question').notNull(),
  goldPmids: text('gold_pmids')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  retrieved: jsonb('retrieved').notNull().default(sql`'[]'::jsonb`),
  answer: text('answer'),
  cited: jsonb('cited').notNull().default(sql`'[]'::jsonb`),
  recallAt8: numeric('recall_at_8', { precision: 5, scale: 4 }),
  citationSupportRate: numeric('citation_support_rate', { precision: 5, scale: 4 }),
  faithfulness: numeric('faithfulness', { precision: 5, scale: 4 }),
  details: jsonb('details').notNull().default(sql`'{}'::jsonb`),
});

export const usageEvents = pgTable('usage_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  kind: text('kind').notNull(), // chat | rewrite | judge | embed | rerank
  model: text('model'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  costUsd: numeric('cost_usd', { precision: 10, scale: 6 }),
  messageId: bigint('message_id', { mode: 'number' }),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

// ---------- row types ----------

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
export type Chunk = typeof chunks.$inferSelect;
export type NewChunk = typeof chunks.$inferInsert;
export type IngestRun = typeof ingestRuns.$inferSelect;
export type IngestItem = typeof ingestItems.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type EvalRun = typeof evalRuns.$inferSelect;
export type EvalResult = typeof evalResults.$inferSelect;
export type UsageEvent = typeof usageEvents.$inferSelect;
