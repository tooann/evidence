import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  MINIO_ENDPOINT: z.string().min(1),
  MINIO_ACCESS_KEY: z.string().min(1),
  MINIO_SECRET_KEY: z.string().min(1),
  MINIO_BUCKET: z.string().min(1),

  LLM_BASE_URL: z.string().min(1),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  EMBEDDING_BASE_URL: z.string().min(1),
  EMBEDDING_API_KEY: z.string().min(1),
  EMBEDDING_MODEL: z.string().min(1),
  EMBEDDING_DIM: z.coerce.number().int().positive(),
  RERANK_BASE_URL: z.string().min(1),
  RERANK_API_KEY: z.string().min(1),
  RERANK_MODEL: z.string().min(1),

  ACTIVE_CHUNK_VERSION: z.coerce.number().int().positive(),
  ACTIVE_EMBEDDING_MODEL: z.string().min(1),
  PROMPT_VERSION: z.string().min(1),

  NCBI_API_KEY: optionalString,
  NCBI_EMAIL: optionalString,
  NCBI_TOOL: z.string().min(1),

  LANGFUSE_PUBLIC_KEY: optionalString,
  LANGFUSE_SECRET_KEY: optionalString,
  LANGFUSE_HOST: optionalString,
});

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): AppEnv {
  return envSchema.parse(source);
}
