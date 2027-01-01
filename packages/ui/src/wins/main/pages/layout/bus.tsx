import { useSetAtom, useAtomValue } from "jotai";
import { useLocation, useNavigate } from "react-router-dom";
import { memo, useRef, type FC, useEffect, useCallback, startTransition } from "react";
import { Log } from "@/common/lib/log";
import { useUser } from "@/common/store/user";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { themeAtom } from "@/wins/main/atoms/theme";
import { RendererDevice } from "@/common/lib/device";
import { RendererWindow } from "@/common/lib/window";
import { NeteaseAPITrack } from "@/common/netease/api";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { RendererModified } from "@/common/lib/modified";
import { playModalAtom } from "@/wins/main/atoms/layout";
import { RoutePath, RoutePathMain } from "@/common/routes";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { NeteaseTrackRecord } from "@/common/netease/models";
import { useListenable } from "@/common/hooks/use-listenable";
import { repeatModeControls } from "@/common/constants/repeat";
import { useAudioOutput } from "@/common/hooks/use-audio-output";
import { useNativeRadio } from "@/wins/main/hooks/use-native-radio";
import { useNativeBridge } from "@/wins/main/hooks/use-native-bridge";
import { useNativePanels } from "@/wins/main/hooks/use-native-panels";
import { isDisplayResource } from "@/wins/main/hooks/use-display-action";
import { fmModeAtom, intelligenceModeAtom } from "@/wins/main/atoms/track";
import { openSpotlightDetail } from "@/wins/main/lib/open-spotlight-detail";
import { useAgentToolHandle } from "@/wins/main/hooks/use-agent-tool-handle";
import { useIslandPlayerAction } from "@/wins/main/hooks/use-island-player-action";
import { useMacOSPreferencesBridge } from "@/wins/main/hooks/use-macos-preferences-bridge";
import { playable, useNativeAvailability } from "@/wins/main/hooks/use-native-availability";
import {
  NeteaseServicesAlbum,
  NeteaseServicesTrack,
  NeteaseServicesPlaylist
} from "@/common/netease/services";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import type { MessageData } from "@mahiru/ipc/types";

// 组件重建保留消息顺序；渲染进程重载后用新身份隔离展示窗缓存的位置。
const playListSenderId = crypto.randomUUID();
let playListSequence = 0;

const Bus: FC<object> = () => {
  const user = useUser();
  const userRef = useLatestRef(user);
  const likes = user?.likedTrackIDs;
  const locationRef = useLatestRef(useLocation());
  const theme = useAtomValue(themeAtom);
  const setPlayModal = useSetAtom(playModalAtom);
  const player = RendererPlayerHandle.usePlayer();
  // 在首个曲目快照之前同步通知偏好，避免关闭后冷启动仍出现一次通知。
  useNativeBridge(player.audio);
  const syncRadio = useNativeRadio();
  const syncPanels = useNativePanels();
  const scheduleAvailability = useNativeAvailability(player.playlist, user, playListSenderId);
  const { setDevice, views, selected } = useAudioOutput(player.audio.outputTarget);

  //#region -------- 需要推送给别人的BUS --------
  // 1. progress、info、player 歌曲、歌词、主题、进度信息
  const updateProgressBus = useCallback(
    (event?: Event) => {
      const { audio } = player;
      const reset = event?.type === "loadstart";
      RendererIPCMessageBus.progress.deliver({
        ...audio.progress,
        currentTime: audio.currentTime,
        duration: reset ? 0 : audio.progress.duration,
        buffered: reset ? 0 : audio.progress.buffered,
        immediate: reset || event?.type === "seeked"
      });
    },
    [player]
  );
  const fmMode = useAtomValue(fmModeAtom);
  const intelligenceMode = useAtomValue(intelligenceModeAtom);
  const updateMetaBus = useCallback(() => {
    const track = player.current.track;
    const meta: MessageData<"bus_deliver_track_meta"> = {
      playlistMarkId: player.playlist.mark_id,
      track,
      nextTrackID: player.playlist.peek(false)?.id,
      liked: !!(track && likes?.ids[track.id]),
      likeEnabled: !!likes,
      lyric: player.current.lyric,
      repeat: player.playlist.repeat,
      shuffle: player.playlist.shuffle,
      rmActive: player.current?.rmActive || false,
      tlActive: player.current?.tlActive || false,
      tlLanguages: player.activeTranslationLanguages,
      noteActive: player.current?.noteActive || false,
      quality: player.current.audio?.quality,
      status: player.statusText,
      mode: fmMode ? "fm" : intelligenceMode ? "intelligence" : "normal"
    };
    RendererIPCMessageBus.trackMeta.deliver(meta);
    syncRadio(meta);
    syncPanels(meta);
  }, [fmMode, intelligenceMode, likes, player, syncRadio, syncPanels]);
  const updateThemeBus = useCallback(() => {
    RendererIPCMessageBus.theme.deliver(theme);
  }, [theme]);
  useEffect(() => {
    player.audio.addEventListener("timeupdate", updateProgressBus, { passive: true });
    player.audio.addEventListener("play", updateProgressBus, { passive: true });
    player.audio.addEventListener("pause", updateProgressBus, { passive: true });
    player.audio.addEventListener("error", updateProgressBus, { passive: true });
    player.audio.addEventListener("loadstart", updateProgressBus, { passive: true });
    player.audio.addEventListener("progress", updateProgressBus, { passive: true });
    player.audio.addEventListener("durationchange", updateProgressBus, { passive: true });
    player.audio.addEventListener("seeked", updateProgressBus, { passive: true });
    return () => {
      player.audio.removeEventListener("timeupdate", updateProgressBus);
      player.audio.removeEventListener("play", updateProgressBus);
      player.audio.removeEventListener("pause", updateProgressBus);
      player.audio.removeEventListener("error", updateProgressBus);
      player.audio.removeEventListener("loadstart", updateProgressBus);
      player.audio.removeEventListener("progress", updateProgressBus);
      player.audio.removeEventListener("durationchange", updateProgressBus);
      player.audio.removeEventListener("seeked", updateProgressBus);
    };
  }, [player.audio, updateProgressBus]);
  useEffect(() => player.addListener(updateMetaBus), [player, updateMetaBus]);
  // 红心状态由用户资料更新，不需要等播放器下次切歌才显示。
  useEffect(updateMetaBus, [updateMetaBus]);
  useEffect(updateThemeBus, [updateThemeBus]);

  // 2. historyBus 播放历史推送（仅display）
  const updateHistoryBus = useCallback(() => {
    RendererIPCMessageBus.history.deliver({ list: player.history.list });
  }, [player.history]);
  useEffect(() => {
    updateHistoryBus();
    return player.history.addListener(updateHistoryBus);
  }, [player.history, updateHistoryBus]);

  // 成员和显示顺序变化时推送快照，切歌只同步位置。
  const playListSnapshotRef = useRef<Nullable<MessageData<"bus_deliver_play_list_position">>>(null);
  const updatePlayListBus = useCallback(() => {
    const snapshot = {
      senderId: playListSenderId,
      sequence: ++playListSequence,
      version: player.playlist.listVersion,
      position: player.playlist.pos(),
      markId: player.playlist.mark_id
    };
    playListSnapshotRef.current = snapshot;
    const list = player.playlist.list();
    RendererIPCMessageBus.playList.deliver({ list, ...snapshot });
    scheduleAvailability(list, snapshot.version);
  }, [player.playlist, scheduleAvailability]);
  const syncPlayListBus = useCallback(() => {
    const previous = playListSnapshotRef.current;
    const version = player.playlist.listVersion;
    const markId = player.playlist.mark_id;
    const position = player.playlist.pos();
    if (!previous || previous.version !== version || previous.markId !== markId) {
      updatePlayListBus();
    } else if (previous.position !== position) {
      const snapshot = {
        version,
        markId,
        position,
        senderId: playListSenderId,
        sequence: ++playListSequence
      };
      playListSnapshotRef.current = snapshot;
      RendererIPCMessageBus.playListPosition.deliver(snapshot);
    }
  }, [player.playlist, updatePlayListBus]);
  useEffect(() => {
    updatePlayListBus();
    return player.playlist.addListener(syncPlayListBus);
  }, [player.playlist, syncPlayListBus, updatePlayListBus]);

  // 3. outputBus 播放设备推送（仅display）
  const updateOutputs = useCallback(() => {
    RendererDevice.platform.then((platform) => {
      // window 自带分类
      if (platform === "win32") {
        return RendererIPCMessageBus.output.deliver({
          selected,
          views: views.map((v) => ({
            deviceId: v.deviceId,
            displayName: v.label
          }))
        });
      }
      RendererIPCMessageBus.output.deliver({
        selected,
        views: views.map((v) => {
          let displayName;
          if (v.label === v.displayName) {
            displayName = v.label;
          } else if (v.label && v.displayName) {
            displayName = `${v.displayName}(${v.label})`;
          } else {
            displayName = v.label || v.displayName || "Unknown Device";
          }
          return {
            deviceId: v.deviceId,
            displayName
          };
        })
      });
    });
  }, [selected, views]);
  useEffect(updateOutputs, [updateOutputs]);

  const updateBus = useLatestRef((forcePlayList = false) => {
    updateMetaBus();
    updateProgressBus();
    updateThemeBus();
    updateOutputs();
    updateHistoryBus();
    if (forcePlayList) updatePlayListBus();
    else syncPlayListBus();
  });
  // 原生进程重启前后可用性可能一直为 true。每次连接都直接补发完整快照，
  // 不经过播放操作队列的防抖和 React 重渲染，也不在主进程常驻第二份播放列表。
  useEffect(
    () =>
      RendererIPC.MessageChannel.listen(
        "message_deliver_ui_native_available",
        "process",
        (ready) => {
          if (ready) updateBus.current(true);
        }
      ),
    [updateBus]
  );
  //#endregion

  //#region -------- 需要接收并处理的BUS/消息 --------
  // 1. playerAction 播放动作，比如上一首、下一首等
  const windowCurrent = useListenable(RendererWindow.current);
  const playerActionBus = useListenable(RendererIPCMessageBus.playerAction);
  const handleIslandAction = useIslandPlayerAction();
  useEffect(() => {
    const actions = playerActionBus.data;
    if (actions.length === 0) return;
    RendererIPCMessageBus.consume(playerActionBus.type);

    for (const action of actions) {
      if (typeof action !== "string") {
        if (action.type === "spotlight-detail") {
          void openSpotlightDetail(action, player.playlist, player.current.track?.detail).catch(
            (error) => Log.warn("Bus", "Spotlight 打开详情失败", error)
          );
          continue;
        }
        if (action.type === "island-track") {
          const track = player.current.track;
          if (track?.id === action.trackID) {
            void handleIslandAction(action, track.detail).catch((error) =>
              Log.warn("Bus", "灵动岛操作失败", error)
            );
          }
          continue;
        }
        if (action?.type === "repeat") {
          player.playlist.repeat = action.mode;
          continue;
        }
        if (
          action?.type === "seek" &&
          player.current.track?.id === action.trackID &&
          player.audio.progress.trackID === action.trackID &&
          Number.isFinite(action.percent) &&
          action.percent >= 0 &&
          action.percent <= 100
        ) {
          player.audio.currentTime = `${action.percent}%`;
        }
        continue;
      }
      switch (action) {
        case "play":
          player.audio.play();
          break;
        case "pause":
          player.audio.pause();
          break;
        case "play-toggle":
          if (player.audio.paused) {
            player.audio.play();
          } else {
            player.audio.pause();
          }
          break;
        case "previous":
          player.playlist.last(true);
          break;
        case "next":
          player.playlist.next(true);
          break;
        case "open-now-playing":
          setPlayModal(true);
          break;
        case "shuffle-toggle":
          if (!fmMode && !intelligenceMode) player.playlist.shuffle = !player.playlist.shuffle;
          break;
        case "repeat-cycle":
          player.playlist.repeat = repeatModeControls[player.playlist.repeat].next;
          break;
        case "toggle-lyric-version-rm":
          RendererPlayerHandle.player.toggleLyric("rm");
          RendererPlayerHandle.player.afterUpdate(updateBus.current);
          break;
        case "toggle-lyric-version-tl":
          RendererPlayerHandle.player.toggleLyric("tl");
          RendererPlayerHandle.player.afterUpdate(updateBus.current);
          break;
        case "update":
          updateBus.current(true);
          break;
      }
    }
  }, [
    fmMode,
    handleIslandAction,
    intelligenceMode,
    player,
    player.audio,
    player.playlist,
    playerActionBus.data,
    playerActionBus.type,
    setPlayModal,
    updateBus,
    windowCurrent
  ]);

  // 2. mainBusUpdater 请求式bus, 请求bus再次推送
  const mainBusUpdater = useListenable(RendererIPCMessageBus.updater);
  useEffect(() => {
    const actions = mainBusUpdater.data;
    if (actions.length === 0) return;
    RendererIPCMessageBus.consume(mainBusUpdater.type);

    for (const action of actions) {
      switch (action) {
        case "track-meta":
          updateMetaBus();
          break;
        case "track-progress":
          updateProgressBus();
          break;
        case "theme":
          updateThemeBus();
          break;
        case "output":
          updateOutputs();
          break;
        case "history":
          updateHistoryBus();
          break;
        case "play-list":
          updatePlayListBus();
          break;
      }
    }
  }, [
    updateThemeBus,
    updateMetaBus,
    updateProgressBus,
    updateOutputs,
    updateHistoryBus,
    updatePlayListBus,
    mainBusUpdater.data,
    mainBusUpdater.type
  ]);

  // 3. playerChangeBus 播放列表变化处理
  const playlistActionBus = useListenable(RendererIPCMessageBus.playlistAction);
  // 是否正在应用更改
  const applyingChanges = useRef(false);
  // 变更队列
  const appliedChangesQueue = useRef<MessageData<"bus_dispatch_playlist_action">[]>([]);
  const fmModeRef = useLatestRef(fmMode);
  const setIntelligenceMode = useSetAtom(intelligenceModeAtom);

  const applyPlayerChanges = useCallback(async () => {
    if (applyingChanges.current) return;
    applyingChanges.current = true;

    const fetchTrackList = async (
      sourceType: NeteaseTrackRecordSourceType,
      sourceID: number,
      allIDs: number[]
    ) => {
      switch (sourceType) {
        case "playlist": {
          const playlist = await NeteaseServicesPlaylist.id(sourceID);
          const records = new Map(
            NeteaseTrackRecord.fromPlaylist(playlist).map((track) => [track.id, track])
          );
          return allIDs.flatMap((id) => {
            const track = records.get(id);
            return track ? [track] : [];
          });
        }
        case "album": {
          const album = await NeteaseServicesAlbum.id(sourceID);
          return album.tracks;
        }
        case "fm":
        case "intelligence":
        case "other": {
          const tracks = await NeteaseServicesTrack.ids(allIDs);
          return tracks.map(
            (detail) => new NeteaseTrackRecord({ detail, sourceID, sourceName: sourceType })
          );
        }
      }
    };

    let change: Undefinable<MessageData<"bus_dispatch_playlist_action">>;
    while ((change = appliedChangesQueue.current.shift())) {
      let actionError: unknown;
      try {
        if (change.type === "playTrack") {
          const { trackID } = change;
          if (player.current.track?.id === trackID) {
            if (change.native && !playable(player.current.track.detail, userRef.current)) continue;
            player.audio.play();
            continue;
          }

          const existingIndex = player.playlist.locate(trackID);
          if (existingIndex !== -1) {
            // jump 只验证下标。不能借用 next/last 的自动跳过逻辑，否则点击禁播项
            // 会误播其他歌曲。以主窗口在执行这一刻持有的账号和曲目为准。
            if (change.native) {
              const target = player.playlist.listRaw().find((t) => t.id === trackID);
              if (!target || !playable(target.detail, userRef.current)) continue;
            }
            player.playlist.jump(existingIndex);
            continue;
          }

          const detail = await NeteaseServicesTrack.idEnsure(trackID);
          if (change.native && !playable(detail, userRef.current)) continue;
          const track = new NeteaseTrackRecord({
            detail,
            sourceID: 0,
            sourceName: "other"
          });
          player.playlist.add(track, "next");
          player.playlist.jump(track);
        } else if (change.type === "replacePlaylistAndPlay") {
          const { allIDs, markId, trackID, sourceID, trackIdx, detailType, sourceType } = change;

          const hasChange = (() => {
            const id_matched = player.playlist.mark_id === markId;
            if (!id_matched) return true;
            if (detailType === "album" || detailType === "artist" || detailType === "search")
              return false;
            const current = player.playlist.listRaw();
            if (current.length !== allIDs.length) return true;
            return !current.every(
              (t, i) => t.id === allIDs[i] && t.sourceID === sourceID && t.sourceName === sourceType
            );
          })();
          if (hasChange) {
            const records = await fetchTrackList(sourceType, sourceID, allIDs);
            const track =
              records.find((record) => record.id === trackID) ?? records[trackIdx] ?? records[0];

            if (!track) throw new Error("找不到可播放的歌曲");
            if (player.playlist.same(records)) {
              player.playlist.jump(track);
            } else {
              player.playlist.replace(records, track, markId);
            }
          } else {
            player.playlist.jump(player.playlist.locate(trackID));
          }
        } else if (change.type === "addListToPlaylistEnd") {
          const { allIDs, sourceID, sourceType } = change;

          const records = await fetchTrackList(sourceType, sourceID, allIDs);

          player.playlist.addList(records);
        } else if (change.type === "addToPlaylistNext" || change.type === "addToPlaylistLast") {
          const { type, trackID, sourceID, sourceType } = change;
          if (player.current.track?.id === trackID) continue;

          if (change.native) {
            const record = player.playlist.listRaw().find((t) => t.id === trackID);
            if (record && playable(record.detail, userRef.current))
              player.playlist.add(record, "next");
            continue;
          }
          const track = new NeteaseTrackRecord({
            detail: await NeteaseServicesTrack.idEnsure(trackID),
            sourceName: sourceType,
            sourceID: sourceID
          });
          player.playlist.add(track, type === "addToPlaylistNext" ? "next" : "end");
        } else if (change.type === "repeatMode") {
          if (change.value) player.playlist.repeat = change.value;
        } else if (change.type === "shuffleMode") {
          if (typeof change.value === "boolean") player.playlist.shuffle = change.value;
        } else if (change.type === "fmModeDislike") {
          const current = player.current.track;
          if (
            !current ||
            !fmModeRef.current ||
            (change.trackID != null && current.id !== change.trackID)
          )
            continue;
          void NeteaseAPITrack.personalFMTrash(current.id);
          player.playlist.remove(current);
        } else if (change.type === "intelligenceMode") {
          startTransition(() => {
            change?.type === "intelligenceMode" && setIntelligenceMode(change?.value);
          });
        } else if (change.type === "lyricJump") {
          if (Number.isFinite(change.timeMS) && change.timeMS >= 0) {
            player.audio.currentTime = change.timeMS / 1000;
            player.paused && player.audio.play();
          }
        }
      } catch (err) {
        actionError = err;
        Log.error("Bus", "applyPlayerChangesError:", err);
      } finally {
        if (change.requestID) {
          RendererIPCMessageBus.playlistActionResult.deliver({
            requestID: change.requestID,
            ok: !actionError,
            ...(actionError
              ? {
                  error: actionError instanceof Error ? actionError.message : "播放操作失败"
                }
              : {})
          });
        }
      }
    }

    applyingChanges.current = false;
  }, [fmModeRef, player, setIntelligenceMode, userRef]);
  useEffect(() => {
    const changes = playlistActionBus.data;
    if (changes.length === 0) return;
    RendererIPCMessageBus.consume(playlistActionBus.type);

    // 添加变更数据到队列
    appliedChangesQueue.current.push(...changes);
    // 启动变更应用
    void applyPlayerChanges();
  }, [applyPlayerChanges, playlistActionBus.data, playlistActionBus.type]);

  // 4. 处理 display 合并消息
  const navigate = useNavigate();
  const displayBus = useListenable(RendererIPCMessageBus.display);
  useEffect(() => {
    const data = displayBus.data;
    if (!data.length) return;
    RendererIPCMessageBus.consume(displayBus.type);
    const action = data.findLast((item) => item.type !== "search" && item.type !== "settings");
    if (!action) return;
    let target: string;
    switch (action.type) {
      case "album":
        target = RoutePath.withQuery(RoutePathMain.album, { id: action.id });
        break;
      case "artist":
        target = RoutePath.withQuery(RoutePathMain.artist, { id: action.id });
        break;
      case "playlist":
        target = RoutePathMain.playlist.withQuery(action.id, action.source, action.scope);
        break;
      case "history":
        target = RoutePathMain.history;
        break;
      case "star":
        target = RoutePathMain.star;
        break;
      default:
        return;
    }
    const current = locationRef.current;
    if (current.pathname + current.search !== target) {
      if (isDisplayResource(current, action, userRef.current?.likedPlaylist.id)) {
        navigate(target, { replace: true });
      } else {
        navigate(target);
      }
    }
    setPlayModal(false); // 关闭播放页面

    RendererWindow.current.focus();
  }, [displayBus.data, displayBus.type, locationRef, navigate, setPlayModal, userRef]);

  // 5. 处理设备切换
  const viewsRef = useLatestRef(views);
  useEffect(() => {
    return RendererWindow.display.listenMessage(
      "message_dispatch_device_output_set",
      (deviceId) => {
        const views = viewsRef.current;
        if (!views.find((v) => v.deviceId === deviceId)) return;
        setDevice(deviceId);
      }
    );
  }, [setDevice, viewsRef]);

  // 6. 处理资源修改重载请求
  const modifiedBus = useListenable(RendererIPCMessageBus.modified);
  // 用 ref 读取最新 user/location 不然容易依赖循环
  useEffect(() => {
    const modifies = modifiedBus.data;
    if (modifies.length === 0) return;
    RendererIPCMessageBus.consume(modifiedBus.type);

    for (const m of modifies) {
      switch (m.type) {
        case "playlist-update":
          RendererModified.mark({
            type: "playlist",
            id: m.id,
            source: m.source
          });
          break;
        case "user-playlist": {
          const user = userRef.current;
          user &&
            RendererModified.mark({
              type: "userPlaylist",
              user
            });
          break;
        }
        case "remove-playlist": {
          const { id } = RoutePathMain.playlist.parseQuery(locationRef.current, false);
          if (id !== m.id) break;
          RendererModified.mark({
            navigate,
            type: "removePlaylist",
            id: m.id,
            homePath: RoutePathMain.home
          });
          break;
        }
        case "album":
          RendererModified.mark({
            type: "album",
            id: m.id
          });
      }
    }
  }, [modifiedBus.data, modifiedBus.type, navigate, userRef, locationRef]);
  // 7. 处理Agent工具请求
  useAgentToolHandle();
  // 8. 原生窗口与 macOS 设置同步给主进程
  useMacOSPreferencesBridge();
  //#endregion

  return null;
};

export default memo(Bus);
