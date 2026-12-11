import { expect, open, test } from "nsh/test";
import { cmdHistory, cmdText, connected, historyMove } from "./nsh/session";

test("主界面呈现连接、操作与按键表", async () => {
  const app = await open("./App.tsx");
  const texts = app.texts();
  expect(texts).toContain("Pocket Master Custom Control");
  expect(texts).toContain("读取配置");
  expect(texts).toContain("保存修改");
  expect(texts).toContain("KEY1");
  expect(texts).toContain("KEY8");
});

test("手册从 USAGE.md 生成的内容能显示", async () => {
  const app = await open("./App.tsx");
  await app.press("跳过");
  await app.press("手册");
  const texts = app.texts();
  expect(texts).toContain("一、认识你的控制器");
  expect(texts).toContain("九、使用与保养提示");
  expect(texts).toContain("脚下的 8 个按键");
  // TOC 项可点击跳转，且不会因测量/滚动抛错
  await app.press("五、自定义按键功能");
  expect(app.texts()).toContain("五、自定义按键功能");
});

test("命令历史上下移动", () => {
  connected.set(true);
  cmdHistory.length = 0;
  cmdHistory.push("debug on", "debug off");
  cmdText.set("");

  // 新输入状态在历史末尾；向上逐条回看，向下回到最新，再向下回到空输入。
  historyMove(-1);
  expect(cmdText()).toBe("debug on");
  historyMove(1);
  expect(cmdText()).toBe("debug off");
  historyMove(1);
  expect(cmdText()).toBe("");

  connected.set(false);
  cmdHistory.length = 0;
});
