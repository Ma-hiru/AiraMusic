import { app as electronApp } from "electron";
import { MainHandle } from "@/lib/handle";
import { MainApp, MainEntry } from "@/entry";
import { runUpdateAfterExit, updateHandoffSwitch } from "@/lib/update-handoff";

if (electronApp.commandLine.hasSwitch(updateHandoffSwitch)) {
  void runUpdateAfterExit(electronApp.commandLine.getSwitchValue(updateHandoffSwitch));
} else {
  const app = new MainApp();
  const entry = new MainEntry(app);
  MainHandle.save(app);
  entry.tryRun();
}
