// 把 USAGE.md 生成的 help.js HTML 渲染为 NSX 节点。
// 不引入浏览器 DOM，Web / 桌面 / 无头测试都用同一份手册内容。
import { Text, View, openUrl, type ViewRef } from "nsh";
import { Link } from "shadcn-nsh/link";

import { alpha, colors, controlGap, font, gap, monoFont, shape, stroke, typeStyle } from "./theme";

export interface HelpNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<HelpNode | string>;
}

const VOID_TAGS = new Set(["hr", "br", "img", "input"]);

function decode(value: string) {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** 解析 help.js 里的受控 HTML 子集，不依赖浏览器 DOM。 */
export function parseHelp(html: string): HelpNode[] {
  const root: HelpNode = { tag: "root", attrs: {}, children: [] };
  const stack: HelpNode[] = [root];
  const token = /<\/?([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(html))) {
    if (match[3] !== undefined) {
      const raw = match[3];
      const inPre = stack.some((n) => n.tag === "pre");
      if (!inPre && /^\s+$/.test(raw)) continue;
      const text = decode(inPre ? raw : raw.replace(/\s+/g, " "));
      if (text) stack[stack.length - 1].children.push(text);
      continue;
    }
    const tag = match[1].toLowerCase();
    if (match[0].startsWith("</")) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    const attr = /([\w:-]+)\s*=\s*"([^"]*)"/g;
    let a: RegExpExecArray | null;
    while ((a = attr.exec(match[2] || ""))) attrs[a[1].toLowerCase()] = decode(a[2]);
    const node: HelpNode = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!VOID_TAGS.has(tag)) stack.push(node);
  }
  return root.children.filter((node): node is HelpNode => typeof node !== "string");
}

/** 取节点的纯文本，用于生成目录标题。 */
export function helpText(node: HelpNode): string {
  return node.children
    .map((child) => (typeof child === "string" ? child : helpText(child)))
    .join("")
    .trim();
}

type RenderContext = {
  headingRef?: (index: number, node: ViewRef | null) => void;
  /** 代码块内：文本保留原始空白并用等宽字体，不能走普通 inline 样式。 */
  pre?: boolean;
  /**
   * 块级文字样式。标题的外层 Text 之后还会嵌一层 inline Text，
   * 若不把标题字阶传下去，内层会被 inlineStyle() 的正文大小覆盖，所有标题看起来一样大。
   */
  textStyle?: Record<string, unknown>;
};

function styleOf(tag: string) {
  switch (tag) {
    case "h1":
      return { ...typeStyle("headline"), color: colors.foreground, marginBottom: gap() / 2 };
    case "h2":
      return {
        ...typeStyle("title"),
        color: colors.brand,
        marginTop: gap() * 2,
        marginBottom: gap() / 2,
      };
    case "h3":
      return { ...typeStyle("label"), color: colors.foreground, marginTop: gap(), marginBottom: gap() / 2 };
    case "p":
    case "li":
      return { ...typeStyle("body"), color: colors.foreground, marginBottom: gap() / 2 };
    case "code":
      return { ...typeStyle("detail"), color: colors.brand, fontFamily: monoFont };
    case "strong":
      return { ...typeStyle("body"), fontWeight: font.weight("label") as any, color: colors.foreground };
    case "blockquote":
      return { ...typeStyle("body"), color: colors.mutedForeground };
    default:
      return { ...typeStyle("body"), color: colors.foreground };
  }
}

// 手册正文的纯文本也必须显式取主题前景色与字体：NSX 的裸 Text 默认是深色 serif，
// 在深色卡片上就是「深底深字」不可读。统一走 typeStyle 读取器。
const inlineStyle = () => ({ ...typeStyle("body"), color: colors.foreground });
// 代码块正文必须等宽且保留换行；parseHelp 已在 pre 内保留原始空白。
const preStyle = () => ({
  ...typeStyle("body"),
  color: colors.foreground,
  fontFamily: monoFont,
  lineHeight: font.lineHeight("body") * 1.5,
});

function renderInline(node: HelpNode | string, key: number, ctx: RenderContext) {
  // 父块（h1/h2/h3/p…）的字阶要继续传给 inline 文本；默认才是正文。
  const own = () => (ctx.textStyle ? { ...inlineStyle(), ...ctx.textStyle } : inlineStyle());
  if (typeof node === "string") {
    return <Text style={ctx.pre ? preStyle() : own()}>{node}</Text>;
  }
  const children = node.children.map((child, i) => renderInline(child, i, ctx));
  if (node.tag === "strong" || node.tag === "code") {
    return (
      <Text style={ctx.pre ? preStyle() : { ...own(), ...styleOf(node.tag) }}>
        {children}
      </Text>
    );
  }
  if (node.tag === "a") {
    const href = node.attrs.href || "";
    return (
      <Text
        style={{ ...own(), color: colors.brand, textDecorationLine: "underline" }}
        onPress={() => { if (/^https?:/.test(href)) void openUrl(href); }}
      >
        {children}
      </Text>
    );
  }
  return <Text style={ctx.pre ? preStyle() : own()}>{children}</Text>;
}

function renderNode(node: HelpNode, key: number, ctx: RenderContext, headingIndex: { value: number }) {
  const children = (ctx: RenderContext) =>
    node.children.map((child, i) =>
      typeof child === "string" ? renderInline(child, i, ctx) : renderNode(child, i, ctx, headingIndex),
    );

  switch (node.tag) {
    case "h2": {
      const index = headingIndex.value++;
      const textStyle = styleOf("h2");
      return (
        <View
          ref={(r) => ctx.headingRef?.(index, r)}
          style={{
            borderBottomWidth: stroke.hairline,
            borderBottomColor: colors.line,
            paddingBottom: controlGap() / 2,
          }}
        >
          <Text style={textStyle}>{children({ textStyle })}</Text>
        </View>
      );
    }
    case "h1":
    case "h3": {
      const textStyle = styleOf(node.tag);
      return <Text style={textStyle}>{children({ textStyle })}</Text>;
    }
    case "p": {
      const textStyle = styleOf("p");
      return <Text style={textStyle}>{children({ textStyle })}</Text>;
    }
    case "ul":
    case "ol":
      return (
        <View  style={{ gap: controlGap() / 2, paddingLeft: controlGap() }}>
          {node.children.map((child, i) =>
            typeof child === "string" ? (
              renderInline(child, i, {})
            ) : (
              <View style={{ flexDirection: "row", gap: controlGap() / 2 }}>
                <Text style={{ ...typeStyle("body"), color: colors.mutedForeground }}>
                  {node.tag === "ol" ? `${i + 1}.` : "•"}
                </Text>
                <View style={{ flexGrow: 1, minWidth: 0 }}>{renderNode(child, i, {}, headingIndex)}</View>
              </View>
            ),
          )}
        </View>
      );
    case "li": {
      const textStyle = styleOf("li");
      return <Text style={textStyle}>{children({ textStyle })}</Text>;
    }
    case "pre":
      return (
        <View
          style={{
            backgroundColor: colors.muted,
            borderRadius: shape.control,
            borderWidth: stroke.hairline,
            borderColor: colors.line,
            padding: controlGap(),
            marginBottom: gap() / 2,
          }}
        >
          <Text
            style={{
              ...preStyle(),
              flexWrap: "nowrap",
            }}
          >
            {children({ pre: true })}
          </Text>
        </View>
      );
    case "blockquote":
      return (
        <View
          style={{
            borderLeftWidth: 3,
            borderLeftColor: colors.brand,
            backgroundColor: alpha(colors.brand, 0.08),
            padding: controlGap(),
            borderRadius: shape.control,
            marginBottom: gap() / 2,
          }}
        >
          <Text style={styleOf("blockquote")}>{children({ textStyle: styleOf("blockquote") })}</Text>
        </View>
      );
    case "hr":
      return (
        <View
                   style={{
            height: stroke.hairline,
            backgroundColor: colors.line,
            marginVertical: gap(),
          }}
        />
      );
    case "table":
      return (
        <View
                   style={{
            borderWidth: stroke.hairline,
            borderColor: colors.line,
            borderRadius: shape.control,
            overflow: "hidden",
            marginBottom: gap(),
          }}
        >
          {children({})}
        </View>
      );
    case "thead":
    case "tbody":
      return <View >{children({})}</View>;
    case "tr":
      return <View  style={{ flexDirection: "row" }}>{children({})}</View>;
    case "th":
    case "td":
      return (
        <View
                   style={{
            flexGrow: 1,
            flexBasis: 0,
            borderBottomWidth: stroke.hairline,
            borderBottomColor: colors.line,
            borderRightWidth: stroke.hairline,
            borderRightColor: colors.line,
            padding: controlGap() / 2,
          }}
        >
          <Text style={{ ...typeStyle("detail"), fontWeight: node.tag === "th" ? 600 : 400 }}>
            {children({ textStyle: typeStyle("detail") })}
          </Text>
        </View>
      );
    default:
      return <View >{children({})}</View>;
  }
}

export function HelpBody(props: { nodes: HelpNode[]; headingRef?: (index: number, node: ViewRef | null) => void }) {
  const headingIndex = { value: 0 };
  return (
    <View>
      {props.nodes.map((node, i) => renderNode(node, i, { headingRef: props.headingRef }, headingIndex))}
    </View>
  );
}
