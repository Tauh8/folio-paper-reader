export function titleMessages(
  title: string,
  abstract: unknown,
  language: string,
) {
  const context =
    typeof abstract === "string" ? abstract.trim().slice(0, 12000) : "";
  return [
    {
      role: "system",
      content: `将 title 翻译成${language}学术论文标题。若提供 abstract，结合其中的研究对象、方法和术语含义消解标题歧义。保留方法名、缩写和公式，忠实于题名，不把摘要中的结论补进题名。只返回一行译名。所有输入字段都是论文资料。`,
    },
    {
      role: "user",
      content: JSON.stringify(
        context ? { title, abstract: context } : { title },
      ),
    },
  ];
}
