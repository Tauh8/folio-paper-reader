import type { Source } from "./data.ts";
export type Connection = Source & { fromConfig?: boolean };
export type Provider = {
  label: string;
  mark: string;
  color: string;
  base: string;
  models: string[];
  portal?: string;
};
export const providers: Provider[] = [
  {
    label: "DeepSeek",
    mark: "D",
    color: "#3969da",
    base: "https://api.deepseek.com/v1",
    models: ["deepseek-flash"],
    portal: "https://platform.deepseek.com/api_keys",
  },
  {
    label: "OpenAI",
    mark: "O",
    color: "#147d6d",
    base: "https://api.openai.com/v1",
    models: ["gpt-5.4-mini", "gpt-5.4", "gpt-5-mini"],
    portal: "https://platform.openai.com/api-keys",
  },
  {
    label: "Claude",
    mark: "C",
    color: "#ba623e",
    base: "https://api.anthropic.com/v1",
    models: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"],
    portal: "https://platform.claude.com/settings/keys",
  },
  {
    label: "Gemini",
    mark: "G",
    color: "#4d70cd",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-4-hydrogen"],
    portal: "https://aistudio.google.com/apikey",
  },
  {
    label: "通义千问",
    mark: "Q",
    color: "#7058cc",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-flash", "qwen-max"],
    portal: "https://bailian.console.aliyun.com/",
  },
  {
    label: "Kimi",
    mark: "K",
    color: "#273854",
    base: "https://api.moonshot.cn/v1",
    models: ["kimi-k3.1-pro", "kimi-k2.5"],
    portal: "https://platform.moonshot.cn/console/api-keys",
  },
  {
    label: "智谱 GLM",
    mark: "Z",
    color: "#246ab5",
    base: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-5.4", "glm-5.3-flash"],
    portal: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
  },
  { label: "自定义", mark: "+", color: "#697586", base: "", models: [] },
];
export function providerFor(base: string) {
  return (
    providers.find((p) => p.base === base) ?? providers[providers.length - 1]
  );
}
export function defaultsFor(p: Provider, all: Connection[]) {
  const existing = all.find((x) => x.base === p.base);
  return { base: p.base, model: existing?.model ?? p.models[0] ?? "" };
}
