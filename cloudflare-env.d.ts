declare namespace Cloudflare {
  interface Env {
    DEEPSEEK_API_KEY?: string;
    READER_SERVICE_URL?: string;
    READER_SERVICE_TOKEN?: string;
    LOCAL_ASSETS?: Fetcher;
    DB?: D1Database;
    BUCKET?: R2Bucket;
  }
}
