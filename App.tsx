// 单源界面：Web / Windows / macOS / Linux 共用这一份 TSX 与 shadcn-nsh 主题。
// 业务逻辑仍来自未修改的 src/protocol.js、client.js、transport.js、help.js。
import {
  Overlay,
  Scroll,
  Text,
  View,
  effect,
  keymap,
  mount,
  platform,
  signal,
  windowSize,
  type Accessor,
  type InputRef,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { addTranslations } from "nsh/i18n";
import { Badge } from "shadcn-nsh/badge";
import { Button } from "shadcn-nsh/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "shadcn-nsh/dialog";
import { Input } from "shadcn-nsh/input";
import { Link } from "shadcn-nsh/link";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "shadcn-nsh/select";
import { Scrollbar } from "shadcn-nsh/scrollbar";
import { Slider, SliderValue } from "shadcn-nsh/slider";
import { TooltipContent } from "shadcn-nsh/tooltip";
import nshGallery from "shadcn-nsh/themes/nsh-gallery";
import { selectTheme } from "shadcn-nsh/theme";

import {
  attachApi,
  createApiFromTransport,
  helpHtml,
  hasApi,
  requiresUserGesture,
} from "./nsh/bridge";
import { HelpBody, helpText, parseHelp } from "./nsh/help";
import * as session from "./nsh/session";
import type { KeyState, LogEntry } from "./nsh/session";
import {
  alpha,
  colors,
  controlGap,
  font,
  gap,
  metrics,
  monoFont,
  pad,
  rowStyle,
  shape,
  stroke,
  typeStyle,
} from "./nsh/theme";

// 主题必须在首帧前选中；所有颜色、字号、间距都由官方读取器提供。
selectTheme(nshGallery);
// 用 gallery 的滚动条皮肤替换各平台原生指示条，保证日志/手册溢出可见可滚。
Scrollbar.setTheme();

// shadcn-nsh 的 Select 空态/占位符走 nsh/i18n；补齐官方组件的默认键。
addTranslations({
  "en-US": { "ui.noResults": "No results", "ui.select.placeholder": "Select" },
  "zh-CN": { "ui.noResults": "无匹配项", "ui.select.placeholder": "请选择" },
});

const REPO_URL = "https://github.com/myst729/pocket-master-custom-control";
const DOWNLOAD_URL = `${REPO_URL}/releases/latest`;
const POCKET_MASTER_URL = "https://sonicake.net/product/pocket-master/";

// 手册内容仍由 USAGE.md 生成的 help.js 提供；这里只在 NSX 里渲染，Web 与桌面同一份。
const helpNodes = parseHelp(helpHtml);
const helpTitles = helpNodes.filter((n) => n.tag === "h2").map(helpText);
const helpHeadingRefs: Array<ViewRef | undefined> = [];
let helpScrollRef: ScrollRef | undefined;
let helpScrollY = 0;
// 标题相对正文内容顶部的偏移；打开手册后测一次，滚动时据此判定当前章节。
let helpHeadingTops: number[] = [];
// 点击目录跳转后的短时间内锁定高亮，避免途经标题依次闪动。
let helpJumpLockUntil = 0;

async function measureHelpHeadings() {
  const viewport = await helpScrollRef?.measure();
  if (!viewport) return;
  const tops: number[] = [];
  for (const ref of helpHeadingRefs) {
    const m = await ref?.measure();
    tops.push(m ? helpScrollY + m.pagePosition.y - viewport.pagePosition.y : 0);
  }
  helpHeadingTops = tops;
}

// 与旧版一致：判定线取正文视口顶部下方一点，取最后一个越过判定线的 h2；
// 滚到容器底部时末节可能顶不到判定线，直接强制高亮末节。
function syncHelpActive(offsetY: number, viewportH: number, contentH: number) {
  if (Date.now() < helpJumpLockUntil) return;
  if (viewportH > 0 && contentH > 0 && offsetY + viewportH >= contentH - 4) {
    helpActive.set(helpTitles.length - 1);
    return;
  }
  const line = offsetY + font.lineHeight("title");
  let active = 0;
  helpHeadingTops.forEach((top, i) => {
    if (top <= line) active = i;
  });
  if (helpActive() !== active) helpActive.set(active);
}

async function jumpToHelp(index: number) {
  helpActive.set(index);
  helpJumpLockUntil = Date.now() + 450;
  const viewport = await helpScrollRef?.measure();
  if (!viewport) return;
  if (index === helpTitles.length - 1) {
    helpScrollRef?.scrollToEnd({ animated: false });
    return;
  }
  const heading = await helpHeadingRefs[index]?.measure();
  if (!heading) return;
  helpScrollRef?.scrollTo({
    y: helpScrollY + heading.pagePosition.y - viewport.pagePosition.y,
    animated: false,
  });
}

function statusColor(kind: string) {
  if (kind === "on") return colors.success;
  if (kind === "err") return colors.destructive;
  if (kind === "busy") return colors.warning;
  return colors.faint;
}

function logColor(cls: string) {
  if (cls === "err") return colors.destructive;
  if (cls === "fw" || cls === "ble") return colors.info;
  if (cls === "cfg") return colors.warning;
  if (cls === "key") return colors.brand;
  if (cls === "pwr") return colors.success;
  if (cls === "tx") return colors.mutedForeground;
  return colors.foreground;
}

function guideBorder(index: number) {
  return session.guideStep() === index ? colors.brand : colors.border;
}

// 向导目标：Web 需要手势授权时第一步指向“选择设备”，桌面/自动连接时指向“连接设备”。
let connectRef: ViewRef | undefined;
let deviceRef: ViewRef | undefined;
let helpRef: ViewRef | undefined;
let logRef: ViewRef | undefined;
let readRef: ViewRef | undefined;
let saveRef: ViewRef | undefined;
let statusBarRef: ViewRef | undefined;
let logScrollRef: ScrollRef | undefined;
let aboveRef: ViewRef | undefined;

// 原生输入框会保留自己的方向键，Input 的 onKeyDown 在 Web 端收不到 ArrowUp/ArrowDown。
// 只在命令框真正获得焦点时挂载全局 keymap：此时方向键用于翻历史；失焦后立刻解绑，
// 不影响手册、下拉、页面滚动里的方向键。
const cmdFocused = signal(false);
let unbindCmdHistory: (() => void) | undefined;
effect(() => {
  const active = cmdFocused() && session.connected() && session.logOn();
  if (!active) {
    unbindCmdHistory?.();
    unbindCmdHistory = undefined;
    return;
  }
  const offUp = keymap.bind("up", () => session.historyMove(-1), { when: "always" });
  const offDown = keymap.bind("down", () => session.historyMove(1), { when: "always" });
  unbindCmdHistory = () => { offUp(); offDown(); };
});

// 页面可视高度 = 视口减去状态栏（Scroll 的视口高度）。
const bodyMinHeight = signal(0);
effect(() => {
  const viewportH = windowSize().height;
  queueMicrotask(async () => {
    const bar = await statusBarRef?.measure();
    bodyMinHeight.set(Math.max(0, viewportH - (bar?.bounds.size.height ?? 0)));
  });
});

// 日志卡上方内容（标题行 + 操作卡 + 按键表）的实际高度，随窗口宽度/内容实测。
// 用它算出页面 Scroll 内容的确定高度：够放就一屏、不够就随内容长高，日志卡 flexGrow 才有明确上限。
const aboveHeight = signal(0);
effect(() => {
  windowSize().width;
  windowSize().height;
  queueMicrotask(async () => {
    const box = await aboveRef?.measure();
    aboveHeight.set(box?.bounds.size.height ?? 0);
  });
});

// 日志卡最小高度 = 8 行内容区 + 标题行 + 命令行 + 上下 padding/gap。
// 页面剩余空间不足时日志卡收缩到这个值（内容区恰好 8 行），页面出滚动条。
const logCardMinHeight = () =>
  font.lineHeight("body") * 8 +
  font.lineHeight("title") +
  metrics.height.md +
  pad() * 2 +
  controlGap() * 2 +
  stroke.hairline * 2;

// 页面 Scroll 内容的确定高度。
// 日志显示时：取「一屏」与「上方内容 + 间隔 + 日志卡最小高度 + 上下 padding」的较大者，
// 让 NSX 的 flexGrow 有明确上限，日志内容再多也只在卡内滚，不会撑破整页。
// 日志隐藏时：不能继续预留日志卡高度，否则按键区下方会出现一大块空白；只保留上方内容和底部 padding。
const pageContentHeight = () => {
  if (!session.logOn()) return aboveHeight() + pad() * 2;
  return Math.max(
    bodyMinHeight(),
    aboveHeight() + gap() + logCardMinHeight() + pad() * 2,
  );
};

function guideTargetRef(): ViewRef | undefined {
  const step = session.guideStep();
  if (step === 0) return requiresUserGesture() ? deviceRef : connectRef;
  if (step === 1) return readRef;
  if (step === 2) return saveRef;
  if (step === 3) return helpRef;
  return undefined;
}

/** 按键位置图：下排 1–4，上排 5–8。 */
function KeyMap(props: { keyNumber: number }) {
  const active = (n: number) => (n === props.keyNumber ? colors.brand : colors.mutedForeground);
  const cell = (n: number) => (
    <View
      style={{
        width: metricsCell(),
        height: metricsCell(),
        alignItems: "center",
        justifyContent: "center",
        borderWidth: stroke.hairline,
        borderColor: active(n),
        borderRadius: shape.control,
      }}
    >
      <Text style={{ ...typeStyle("caption"), color: active(n) }}>{String(n)}</Text>
    </View>
  );
  return (
    <View style={{ gap: controlGap() / 2 }}>
      <View style={rowStyle(controlGap() / 2)}>{[5, 6, 7, 8].map((n) => cell(n))}</View>
      <View style={rowStyle(controlGap() / 2)}>{[1, 2, 3, 4].map((n) => cell(n))}</View>
    </View>
  );
}

// keymap 小方格用主题控件高度推导，避免手写一套几何值。
function metricsCell() {
  return font.lineHeight("title");
}

function KeyRow(props: { index: number; row: Accessor<KeyState> }) {
  const i = props.index;
  const cc = () => props.row().cc;
  const kind = () => session.protocolKind(cc());
  const options = (): Array<{ value: number; label: string }> => {
    const list = session.valueOptions(cc()).slice();
    const current = props.row().value;
    if (kind() === "select" && !list.some((v) => v.value === current)) {
      list.push({ value: current, label: `${current} · 表中无此项` });
    }
    return list;
  };
  const range = () => session.valueRange(cc());
  const changed = () => session.connected() && session.isRowChanged(i);
  const draft = signal(props.row().value);
  effect(() => draft.set(props.row().value));

  // 未连接时表单整体置空且禁用：用 value="" + 空 placeholder，避免出现 -1 这类内部哨兵值。
  const ccSelect = (blank: boolean, isDisabled: boolean) => (
    <Select
      value={blank ? "" : String(cc())}
      disabled={isDisabled}
      onValueChange={(next) => session.setRowCc(i, Number(next))}
    >
      <SelectTrigger style={{ width: "100%" }}>
        <SelectValue placeholder="" />
      </SelectTrigger>
      <SelectContent accessibilityLabel={`KEY${i + 1} 功能`}>
        {session.ccTable.map((item) => (
          <SelectItem value={String(item.cc)}>
            {`[${item.cc}] ${item.name}`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const valueControl = (blank: boolean, isDisabled: boolean) => {
    if (blank) {
      // 与 CC 无取值项时一致：不渲染任何取值控件，只留一个占位符。
      return <Text style={{ ...typeStyle("body"), color: colors.faint }}>—</Text>;
    }
    const k = kind();
    if (k === "select") {
      return (
        <Select
          value={String(props.row().value)}
          disabled={isDisabled}
          onValueChange={(next) => session.setRowValue(i, Number(next))}
        >
          <SelectTrigger style={{ width: "100%" }}>
            <SelectValue placeholder="选择取值" />
          </SelectTrigger>
          <SelectContent accessibilityLabel={`KEY${i + 1} 取值`}>
            <Each of={options()}>
              {(v) => (
                <SelectItem value={String(v().value)}>
                  {v().label}
                </SelectItem>
              )}
            </Each>
          </SelectContent>
        </Select>
      );
    }
    if (k === "range") {
      return (
        <Slider
          value={draft()}
          min={range() ? range()![0] : 0}
          max={range() ? range()![1] : 127}
          disabled={isDisabled}
          accessibilityLabel={`KEY${i + 1} 取值`}
          style={{ flex: 1, minWidth: 0 }}
          onValueChange={(next) => draft.set(next as number)}
          onValueCommit={(next) => session.setRowValue(i, next as number)}
        >
          <SliderValue format={(value) => String(value)} style={typeStyle("caption")} />
        </Slider>
      );
    }
    return <Text style={{ ...typeStyle("body"), color: colors.faint }}>—</Text>;
  };

  return (
    <View
      style={{
        ...rowStyle(controlGap()),
        paddingVertical: controlGap() / 2,
        borderBottomWidth: stroke.hairline,
        borderBottomColor: colors.line,
      }}
    >
      <View style={{ flex: 2, minWidth: 0, ...rowStyle(controlGap() / 2) }}>
        <Text
          style={{
            ...typeStyle("label"),
            color: changed() ? colors.brand : colors.foreground,
          }}
        >
          {`KEY${i + 1}`}
        </Text>
        <View
          tooltip={
            <TooltipContent>
              <KeyMap keyNumber={i + 1} />
            </TooltipContent>
          }
        >
          <View
            style={{
              width: font.lineHeight("label"),
              height: font.lineHeight("label"),
              alignItems: "center",
              justifyContent: "center",
              borderRadius: shape.control,
              borderWidth: stroke.hairline,
              borderColor: colors.input,
            }}
          >
            <Text style={{ ...typeStyle("caption"), color: colors.mutedForeground }}>?</Text>
          </View>
        </View>
      </View>

      <View style={{ flex: 5, minWidth: 0, ...rowStyle(0) }}>
        <If when={session.connected() && !session.busy()}>{ccSelect(false, false)}</If>
        <If when={session.connected() && session.busy()}>{ccSelect(false, true)}</If>
        <If when={!session.connected()}>{ccSelect(true, true)}</If>
      </View>

      <View style={{ flex: 3, minWidth: 0, ...rowStyle(0) }}>
        <If when={session.connected() && !session.busy()}>{valueControl(false, false)}</If>
        <If when={session.connected() && session.busy()}>{valueControl(false, true)}</If>
        <If when={!session.connected()}>{valueControl(true, true)}</If>
      </View>
    </View>
  );
}

function StatusBar() {
  const connectLabel = () =>
    session.connected() ? "断开设备" : "连接设备";
  const connectDisabled = () =>
    !hasApi() || session.disconnecting() || (!session.connected() && !session.manualDisconnect());
  return (
    <View
      ref={(r) => { statusBarRef = r; }}
      style={{
        borderBottomWidth: stroke.hairline,
        borderBottomColor: colors.line,
        backgroundColor: colors.card,
      }}
    >
      <View
        style={{
          ...rowStyle(controlGap()),
          width: "100%",
          maxWidth: 1200,
          alignSelf: "center",
          paddingHorizontal: pad(),
          paddingVertical: pad(),
        }}
      >
        <View style={{ width: font.size("label"), height: font.size("label"), borderRadius: 999, backgroundColor: statusColor(session.status().kind) }} />
        <Text style={typeStyle("label")}>{session.status().text}</Text>
        <View style={{ flexGrow: 1 }} />
        <Link href={DOWNLOAD_URL} icon style={{ alignSelf: "center" }}>下载</Link>
        <Button class="cursor-pointer"
          ref={(r) => { helpRef = r; }}
          variant="ghost"
          size="default"
          style={{ borderWidth: stroke.hairline, borderColor: guideBorder(3) }}
          onPress={() => session.helpOpen.set(true)}
        >
          手册
        </Button>
        <Button class="cursor-pointer"
          ref={(r) => { logRef = r; }}
          variant="ghost"
          size="default"
          selected={session.logOn()}
          onPress={() => session.setLogEnabled(!session.logOn())}
        >
          日志
        </Button>
        <Button class="cursor-pointer"
          ref={(r) => { connectRef = r; }}
          variant="ghost"
          size="default"
          disabled={connectDisabled()}
          // Web 第一步的目标是“选择设备”，连接按钮不能跟着一起被描边。
          style={{ borderWidth: stroke.hairline, borderColor: requiresUserGesture() ? colors.border : guideBorder(0) }}
          onPress={() => session.toggleConnection()}
        >
          {connectLabel()}
        </Button>
        <If when={requiresUserGesture()}>
          <Button class="cursor-pointer"
            ref={(r) => { deviceRef = r; }}
            variant="secondary"
            size="default"
            style={{ borderWidth: stroke.hairline, borderColor: requiresUserGesture() ? guideBorder(0) : colors.border }}
            disabled={!hasApi() || session.picking()}
            onPress={() => session.connectByUserGesture()}
          >
            选择设备
          </Button>
        </If>
      </View>
    </View>
  );
}

function ActionCard() {
  const disabled = () => !session.connected() || session.busy();
  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderRadius: shape.container,
        borderWidth: stroke.hairline,
        borderColor: colors.border,
        padding: pad(),
        gap: controlGap(),
      }}
    >
      <View style={rowStyle(controlGap())}>
        <Button class="cursor-pointer"
          ref={(r) => { readRef = r; }}
          variant="secondary"
          size="default"
          style={{ borderWidth: stroke.hairline, borderColor: guideBorder(1) }}
          disabled={disabled()}
          onPress={() => session.doGet()}
        >
          读取配置
        </Button>
        <Button class="cursor-pointer"
          ref={(r) => { saveRef = r; }}
          variant="default"
          size="default"
          style={{ borderWidth: stroke.hairline, borderColor: guideBorder(2) }}
          disabled={disabled()}
          onPress={() => session.doSave()}
        >
          保存修改
        </Button>
        <Text style={{ ...typeStyle("body"), color: colors.brand }}>
          {session.dirtyCount() > 0 ? `${session.dirtyCount()} 个按键有未保存修改` : ""}
        </Text>
        <View style={{ flexGrow: 1 }} />
        <Button class="cursor-pointer" variant="destructive" size="default" disabled={disabled()} onPress={() => session.doReset()}>
          恢复默认
        </Button>
        <Button class="cursor-pointer" variant="destructive" size="default" disabled={disabled()} onPress={() => session.doClearDeviceInfo()}>
          清除配对信息
        </Button>
      </View>
    </View>
  );
}

function KeymapCard() {
  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderRadius: shape.container,
        borderWidth: stroke.hairline,
        borderColor: colors.border,
        padding: pad(),
        gap: controlGap(),
      }}
    >
      <View style={rowStyle(controlGap())}>
        <Text style={{ ...typeStyle("title"), color: colors.mutedForeground, flex: 2, minWidth: 0 }}>按键</Text>
        <Text style={{ ...typeStyle("title"), color: colors.mutedForeground, flex: 5, minWidth: 0 }}>功能</Text>
        <Text style={{ ...typeStyle("title"), color: colors.mutedForeground, flex: 3, minWidth: 0 }}>取值</Text>
      </View>
      <Each of={session.keys()} key="index">
        {(row, index) => <KeyRow index={index()} row={row} />}
      </Each>
      <Text style={{ ...typeStyle("body"), color: colors.mutedForeground }}>
        {"可选功能与取值来自 "}
        <Link href={POCKET_MASTER_URL} inline icon>Sonicake Pocket Master</Link>
        {" 用户手册的 MIDI 对照表。保存后配置立即生效，无需重启设备。"}
      </Text>
    </View>
  );
}

function LogCard() {
  let cmdInput: InputRef | undefined;
  // 日志追加后滚到底部；只在日志数量变化时触发，不依赖输入框状态。
  effect(() => {
    session.logs().length;
    queueMicrotask(() => logScrollRef?.scrollToEnd({ animated: false }));
  });
  const logLine = (entry: () => LogEntry) => (
    <Text
      style={{
        ...typeStyle("body"),
        color: logColor(entry().cls),
        fontFamily: monoFont,
        // 长日志按空白换行，避免像 pre 一样横向溢出日志容器。
        flexWrap: "wrap",
        flexShrink: 1,
      }}
    >
      {`${entry().ts}  ${entry().text}`}
    </Text>
  );
  return (
    <View
      style={{
        // 日志卡高度 = clamp(8 行内容 + chrome, 页面剩余空间)：
        // - minHeight 保证内容区至少 8 行；
        // - flexGrow 在页面有剩余时撑满剩余；
        // - 页面高度由 Scroll content 的确定 height 限死，卡片再大也不会撑破整页，
        //   内容超出时由下方内容区 Scroll 自己滚。
        flexGrow: 1,
        flexShrink: 1,
        minHeight: logCardMinHeight(),
        overflow: "hidden",
        backgroundColor: colors.card,
        borderRadius: shape.container,
        borderWidth: stroke.hairline,
        borderColor: colors.border,
        padding: pad(),
        gap: controlGap(),
      }}
    >
      <View style={{ flexShrink: 0, ...rowStyle(controlGap()) }}>
        <Text style={typeStyle("title")}>日志</Text>
        <View style={{ flexGrow: 1 }} />
        <Button class="cursor-pointer"
          variant="ghost"
          size="default"
          disabled={!session.connected()}
          onPress={() => session.doSetVerbose()}
        >
          {`详细日志：${session.verboseOn() ? "开" : "关"}`}
        </Button>
        <Button class="cursor-pointer" variant="ghost" size="default" onPress={() => session.logs.set([])}>清空</Button>
      </View>
      {/* 边框/底色放在外层固定 View：NSX 里 Scroll 自己的边框会跟着内容一起滚，
          溢出时会被顶到中间；包一层不滚的 View 才能让边框固定在内容区四周。 */}
      <View
        style={{
          flexGrow: 1,
          flexShrink: 1,
          // 日志内容区最小 8 行：内容不足时也有可读高度，多出来的空间由 flexGrow 撑满剩余。
          minHeight: font.lineHeight("body") * 8,
          backgroundColor: colors.muted,
          borderRadius: shape.control,
          borderWidth: stroke.hairline,
          borderColor: colors.line,
          padding: controlGap(),
        }}
      >
        <Scroll
          ref={(r) => { logScrollRef = r; }}
          style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
          contentStyle={{ gap: controlGap() / 2 }}
        >
          <Each of={session.logs()}>{logLine}</Each>
        </Scroll>
      </View>
      <If when={session.connected()}>
        <View style={{ flexShrink: 0, ...rowStyle(controlGap()) }}>
          <Input
            ref={(r) => { cmdInput = r; }}
            id="cmdInput"
            value={session.cmdText()}
            // debug 开关只影响命令是否被解析执行；这里只在已连接时才挂载真正的输入框。
            // 命令框不显示任何 placeholder；历史记录用 ↑↓ 切换。
            style={{ flexGrow: 1, minWidth: 0, fontFamily: monoFont, borderColor: colors.input }}
            // gallery 的 focus 描边靠 class，Web 端未必生效；显式给 ring 反馈。
            focusStyle={{
              borderColor: colors.ring,
              boxShadow: `0 0 0 ${stroke.hairline + 2}px ${alpha(colors.ring, 0.4)}`,
            }}
            onFocus={() => cmdFocused.set(true)}
            onBlur={() => cmdFocused.set(false)}
            submitBehavior="submit"
            onChange={({ value }) => session.cmdText.set(value)}
            onSubmit={() => { session.sendCommand(); cmdInput?.focus(); }}
          />
          <Button class="cursor-pointer"
            size="default"
            onPress={() => { session.sendCommand(); cmdInput?.focus(); }}
          >
            发送
          </Button>
        </View>
      </If>
      <If when={!session.connected()}>
        <View style={{ flexShrink: 0, ...rowStyle(controlGap()) }}>
          {/* 未连接时不放真正的输入框：NSX 的 disabled 仍能程序化 focus，静态占位才是可靠禁用。 */}
          <View
            style={{
              flexGrow: 1,
              minWidth: 0,
              height: metrics.height.md,
              justifyContent: "center",
              paddingHorizontal: pad(),
              backgroundColor: colors.muted,
              borderWidth: stroke.hairline,
              borderColor: colors.input,
              borderRadius: shape.control,
            }}
          >
            <Text style={{ ...typeStyle("body"), color: colors.mutedForeground }}>
              连接设备后可输入命令
            </Text>
          </View>
          <Button class="cursor-pointer" size="default" disabled onPress={() => {}}>发送</Button>
        </View>
      </If>
    </View>
  );
}

function ConfirmDialog() {
  return (
    <Dialog
      open={!!session.confirmState()}
      onOpenChange={(next) => { if (!next) session.resolveConfirm(false); }}
    >
      <DialogContent width={400} closeOnBackdropPress={false}>
        <DialogTitle>{session.confirmState()?.title || "确认操作"}</DialogTitle>
        <DialogDescription>{session.confirmState()?.text || ""}</DialogDescription>
        <DialogFooter>
          <DialogClose class="cursor-pointer" variant="secondary" onPress={() => session.resolveConfirm(false)}>取消</DialogClose>
          <DialogClose class="cursor-pointer"
            variant={session.confirmState()?.danger ? "destructive" : "default"}
            onPress={() => session.resolveConfirm(true)}
          >
            {session.confirmState()?.okText || "确定"}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

let helpActive = signal(0);
let helpMeasured = false;

function HelpDialog() {
  const height = () => Math.min(windowSize().height * 0.8, 800);
  const width = () => Math.min(1200, windowSize().width - pad() * 2);
  // 首帧打开手册时重置高亮与滚动位置，并测量各标题偏移；关闭后再打开重测。
  effect(() => {
    if (!session.helpOpen()) {
      helpMeasured = false;
      return;
    }
    if (helpMeasured) return;
    queueMicrotask(async () => {
      helpActive.set(0);
      helpScrollY = 0;
      helpScrollRef?.scrollTo({ y: 0, animated: false });
      await measureHelpHeadings();
      helpMeasured = true;
    });
  });
  return (
    <Dialog open={session.helpOpen()} onOpenChange={(next) => session.helpOpen.set(next)}>
      <DialogContent width={width()} scroll={false} style={{ height: height() }}>
        <View style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, gap: gap() }}>
          {/* 标题栏：标题在左，关闭在右上角；底部分隔线拉开与正文的距离。 */}
          <View
            style={{
              ...rowStyle(controlGap()),
              paddingBottom: controlGap(),
              borderBottomWidth: stroke.hairline,
              borderBottomColor: colors.line,
            }}
          >
            <DialogTitle style={{ flexGrow: 1, minWidth: 0 }}>Pocket Master Custom Control 用户手册</DialogTitle>
            <DialogClose class="cursor-pointer" variant="ghost" size="default" accessibilityLabel="关闭手册">
              关闭
            </DialogClose>
          </View>
          <View style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, flexDirection: "row", alignItems: "stretch", gap: gap() }}>
          <Scroll
            style={{
              width: font.size("headline") * 8,
              flexShrink: 0,
              alignSelf: "stretch",
              borderRightWidth: stroke.hairline,
              borderRightColor: colors.line,
              backgroundColor: colors.background,
            }}
            contentStyle={{ padding: controlGap() / 2, gap: controlGap() / 2 }}
          >
            <Each of={helpTitles}>
              {(title) => {
                const idx = helpTitles.indexOf(title());
                return (
                  <Button class="cursor-pointer"
                    variant={helpActive() === idx ? "secondary" : "ghost"}
                    size="default"
                    style={{ justifyContent: "flex-start" }}
                    onPress={() => void jumpToHelp(idx)}
                  >
                    {title()}
                  </Button>
                );
              }}
            </Each>
          </Scroll>
          <Scroll
            ref={(r) => { helpScrollRef = r; }}
            style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, alignSelf: "stretch" }}
            contentStyle={{ paddingHorizontal: gap() * 2, paddingBottom: gap() * 2 }}
            onScroll={(e) => {
              helpScrollY = e.offset.y;
              syncHelpActive(e.offset.y, e.size.height, e.contentSize.height);
            }}
          >
            <HelpBody
              nodes={helpNodes}
              headingRef={(index, node) => { helpHeadingRefs[index] = node || undefined; }}
            />
          </Scroll>
          </View>
        </View>
      </DialogContent>
    </Dialog>
  );
}

function GuideDialog() {
  const step = () => session.guideStep();
  const box = signal({ top: 0, left: 0, width: 0, height: 0 });
  effect(() => {
    if (step() < 0) return;
    const target = guideTargetRef();
    queueMicrotask(async () => {
      const measured = await target?.measure();
      if (!measured) return;
      const p = pad() / 2;
      box.set({
        top: measured.pagePosition.y - p,
        left: measured.pagePosition.x - p,
        width: measured.bounds.size.width + p * 2,
        height: measured.bounds.size.height + p * 2,
      });
    });
  });
  return (
    <If when={step() >= 0}>
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          pointerEvents: "box-none",
          zIndex: 100,
        }}
      >
        <View
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim }}
          onPress={() => {}}
        />
        <View
          style={{
            pointerEvents: "none",
            position: "absolute",
            top: box().top,
            left: box().left,
            width: box().width,
            height: box().height,
            borderWidth: stroke.hairline + 1,
            borderColor: colors.brand,
            borderRadius: shape.control,
            boxShadow: `0 0 0 4px ${alpha(colors.brand, 0.35)}`,
          }}
        />
        <Overlay anchor={guideTargetRef()} placement="bottom" align="start" offset={controlGap()} margin={pad()}>
          <View
            style={{
              width: Math.min(320, windowSize().width - pad() * 2),
              backgroundColor: colors.card,
              borderWidth: stroke.hairline,
              borderColor: colors.border,
              borderRadius: shape.modal,
              padding: pad(),
              gap: controlGap() / 2,
              boxShadow: "0 12px 40px rgba(0,0,0,0.35)",
            }}
          >
            <View style={rowStyle(controlGap())}>
              <Badge tone="accent">{`${step() + 1} / ${session.GUIDE_STEPS.length}`}</Badge>
              <View style={{ flexGrow: 1 }} />
              <Button class="cursor-pointer" variant="ghost" size="default" onPress={() => session.guideDone()}>跳过</Button>
            </View>
            <Text style={typeStyle("title")}>{session.GUIDE_STEPS[Math.max(0, step())]?.title}</Text>
            <Text style={{ ...typeStyle("body"), color: colors.mutedForeground }}>
              {session.GUIDE_STEPS[Math.max(0, step())]?.desc}
            </Text>
            <View style={{ ...rowStyle(controlGap()), justifyContent: "flex-end", marginTop: controlGap() / 2 }}>
              <Button class="cursor-pointer" variant="secondary" size="default" disabled={step() <= 0} onPress={() => session.prevGuide()}>上一步</Button>
              <Button class="cursor-pointer" size="default" onPress={() => session.nextGuide()}>
                {step() === session.GUIDE_STEPS.length - 1 ? "完成" : "下一步"}
              </Button>
            </View>
          </View>
        </Overlay>
      </View>
    </If>
  );
}

function App() {
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <StatusBar />
      <Scroll
        style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
        contentStyle={{
          width: "100%",
          maxWidth: 1200,
          alignSelf: "center",
          padding: pad(),
          gap: gap(),
          // 确定 height：NSX Web 用绝对定位布局，容器高度必须确定，日志卡的 flexGrow 才有明确上限。
          // 一屏够放时恰为一屏；按键表 + 日志 8 行放不下时按内容高度长高，由这层 Scroll 滚整页。
          height: pageContentHeight(),
        }}
      >
        <View ref={(r) => { aboveRef = r; }} style={{ flexShrink: 0, gap: gap() }}>
          <View style={rowStyle(controlGap())}>
            <Link href={REPO_URL} inline>
              <Text style={typeStyle("headline")}>Pocket Master Custom Control</Text>
            </Link>
            <Button class="cursor-pointer"
              variant="ghost"
              size="default"
              onPress={() => session.openGuide()}
              accessibilityLabel="重看上手引导"
            >
              ?
            </Button>
          </View>
          <ActionCard />
          <KeymapCard />
        </View>
        <If when={session.logOn()}>
          <LogCard />
        </If>
      </Scroll>
      <ConfirmDialog />
      <HelpDialog />
      <GuideDialog />
    </View>
  );
}

const DESKTOP_OSES = new Set(["windows", "macos", "linux"]);

async function bootstrap() {
  // 桌面端换成 serialport-rs 提供的原生串口；其余目标保留 src/transport.js 的 Web Serial。
  // 无头测试运行在 ios runner，原生模块未链接，保持既有 transport 并正常挂载界面。
  if (DESKTOP_OSES.has(platform.os)) {
    try {
      const { createDesktopTransport } = await import("./nsh/desktop-transport");
      attachApi(createApiFromTransport(createDesktopTransport()));
    } catch {
      // 原生串口不可用时继续挂载，UI 会显示当前环境无法访问串口。
    }
  }
  session.initSession();
  mount(App);
}

void bootstrap();
