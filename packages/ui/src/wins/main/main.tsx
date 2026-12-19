import "@/styles/index.scss";
import "@/styles/main.scss";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ipcInit } from "@/common/lib/ipc";
import { installLyricEngine } from "@/common/lib/lyric-playback";
import wasm, { LyricEngine, planLyricLayout } from "@mahiru/wasm";

import App from "./app";

wasm().then(() => {
  installLyricEngine({ LyricEngine, planLyricLayout });
  ipcInit();
  const element = document.getElementById("root")!;
  const root = createRoot(element);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>
  );
});
