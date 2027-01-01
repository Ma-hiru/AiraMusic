import { render, cleanup, fireEvent } from "@testing-library/react";
import { nativeWindows } from "@mahiru/ui/common/utils/native-windows";
import {
  defaultSettings,
  NeteaseSettings
} from "@mahiru/ui/common/netease/models/netease-settings";
import Preference from "@mahiru/ui/common/components/page/settings/content/preference";

vi.mock("@/common/hooks/use-ui-native-available", () => ({ useUINativeAvailable: () => true }));
afterEach(cleanup);
it.each([true, false])("旧版只保存总开关 %s 时，四个窗口沿用原来的渲染选择", (enabled) => {
  const { preference } = NeteaseSettings.fromObject({
    ...defaultSettings,
    preference: { nativeWindows: enabled } as NeteaseSettings["preference"]
  });
  expect(nativeWindows(preference)).toEqual({
    mini: enabled,
    lyric: enabled,
    radio: enabled,
    tray: enabled
  });
  expect(preference.nativeLyricInfoWhenLocked).toBe(true);
  expect(preference.nativeLyricCurrentOnly).toBe(false);
});

it("单项和总开关独立保存，Web 歌词不启用工具栏信息开关", () => {
  let data = defaultSettings.preference;
  const patchSettings = ({ preference }: { preference?: typeof data }) => {
    if (preference) data = preference;
  };
  const view = render(<Preference data={data} patchSettings={patchSettings} />);
  const button = (title: string) =>
    view.getByText(title).closest("section")!.querySelector("button")!;
  const toggle = (title: string) => {
    fireEvent.click(button(title));
    view.rerender(<Preference data={data} patchSettings={patchSettings} />);
  };
  const master = "使用 GPUI 渲染辅助窗口（实验性）";
  const info = "歌词工具栏收起时显示歌曲信息";
  const current = "仅显示当前歌词";
  toggle(current);
  toggle(info);
  toggle("桌面歌词");
  expect(button(info)).toBeDisabled();
  expect(button(current)).toBeDisabled();
  toggle("Radio");
  expect(nativeWindows(data)).toEqual({ lyric: false, mini: true, tray: true, radio: false });
  toggle(master);
  expect(nativeWindows(data)).toEqual({ lyric: false, mini: false, tray: false, radio: false });
  toggle(master);
  expect(nativeWindows(data)).toEqual({ lyric: false, mini: true, tray: true, radio: false });
  toggle("桌面歌词");
  expect(button(info)).toBeEnabled();
  expect(button(current)).toBeEnabled();
  expect(data.nativeLyricCurrentOnly).toBe(true);
  expect(data.nativeLyricInfoWhenLocked).toBe(false);
  toggle("托盘菜单");
  toggle("迷你播放器");
  expect(nativeWindows(data)).toEqual({ lyric: true, mini: false, tray: false, radio: false });
});
