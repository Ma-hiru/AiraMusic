import "streamdown/styles.css";

import { Streamdown } from "streamdown";
import { RendererVersion } from "@/common/lib/version";
import { useAppUpdate } from "@/common/hooks/use-app-update";
import { useDisplayTitleRegister } from "@/wins/display/hooks/use-display-title";
import AppUpdateButton from "@/common/components/page/update-button";

const releaseNoteElements = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "del",
  "blockquote",
  "pre",
  "code",
  "hr",
  "br",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "img"
];

export default function UpdateDisplay() {
  useDisplayTitleRegister("update", "更新");
  const update = useAppUpdate();
  const release = update.state && "version" in update.state ? update.state : undefined;
  const current = update.state?.status === "current";

  return (
    <main className="display-container overflow-y-auto scrollbar scrollbar-show">
      <div className="mx-auto w-full max-w-2xl py-7 sm:py-12">
        <header className="mb-6">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-ink/85">
            <img className="size-8 shrink-0 rounded-lg" alt="" src="/images/logo.svg" />
            {RendererVersion.appName}
          </div>
          <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">
            {release ? `v${release.version}` : "更新"}
          </h1>
          <p className="mt-2 text-sm text-ink/85">
            {current ? "当前版本" : `当前版本 ${RendererVersion.appVersion}`}
          </p>
        </header>
        {release ? (
          <section aria-labelledby="release-notes-title">
            <h2 id="release-notes-title" className="mb-3 text-base font-bold">
              更新日志
            </h2>
            {release.releaseNotes ? (
              <Streamdown
                className="
                  space-y-3 wrap-anywhere text-sm leading-relaxed text-ink
                  [&_h1]:text-base [&_h2]:text-base [&_h3]:text-base
                  [&_ol]:list-decimal [&_ul]:list-disc [&_ol]:pl-5 [&_ul]:pl-5
                "
                mode="static"
                controls={false}
                allowedElements={releaseNoteElements}
                allowElement={({ tagName, properties: { src } }) =>
                  tagName !== "img" ||
                  (typeof src === "string" && URL.parse(src)?.protocol === "https:")
                }
                skipHtml
                unwrapDisallowed>
                {release.releaseNotes}
              </Streamdown>
            ) : (
              <p className="text-sm text-ink/85">暂无更新日志。</p>
            )}
          </section>
        ) : (
          update.state?.status === "error" && <p className="text-sm text-ink/85">检查更新失败。</p>
        )}
        <footer className="mt-6 border-t border-ink/20 pt-4">
          <AppUpdateButton update={update} />
        </footer>
      </div>
    </main>
  );
}
