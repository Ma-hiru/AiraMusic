import { Log } from "@/common/lib/log";
import { RendererIdle } from "@/common/lib/idle";
import { RendererDevice } from "@/common/lib/device";
import { userStoreSnapshot } from "@/common/store/user";
import { NeteaseAPIAuth, NeteaseAPIUser } from "@/common/netease/api";
import {
  NeteaseUser,
  NeteaseCookie,
  type NeteaseUserModel,
  NeteasePlaylistSummary
} from "@/common/netease/models";

export default class _NeteaseUserSource {
  private static async getUserPlaylist(uid: number) {
    if (uid) {
      const { playlist } = await NeteaseAPIUser.playlist({ uid });
      const userPlaylists: NeteaseAPI.NeteasePlaylistSummary[] = [];
      const starPlaylists: NeteaseAPI.NeteasePlaylistSummary[] = [];
      const likedPlaylist: NeteaseAPI.NeteasePlaylistSummary = playlist.shift()!;

      playlist.forEach((item) => {
        if (item.creator.userId === uid) {
          userPlaylists.push(item);
        } else {
          starPlaylists.push(item);
        }
      });

      return {
        userPlaylists,
        starPlaylists,
        likedPlaylist
      };
    }

    return null;
  }

  private static async getUserProfile(uid: number) {
    const [detailResponse, likedResponse] = await Promise.allSettled([
      NeteaseAPIUser.detail(uid),
      NeteaseAPIUser.likedTracks(uid)
    ]);
    if (detailResponse.status === "fulfilled" && likedResponse.status === "fulfilled") {
      const profile = detailResponse.value.profile;
      const { ids, checkPoint } = likedResponse.value;
      const idsSet: Record<number, boolean> = {};
      ids.forEach((id) => (idsSet[id] = true));
      return {
        profile,
        level: detailResponse.value.level,
        listenSongs: detailResponse.value.listenSongs,
        peopleCanSeeMyPlayRecord: detailResponse.value.peopleCanSeeMyPlayRecord,
        likedTrackIDs: {
          ids: idsSet,
          checkPoint
        }
      };
    }

    return null;
  }

  private static reportDeviceName(name: string) {
    return NeteaseAPIUser.reportDeviceName({ deviceName: name })
      .then((res) => res.code === 200)
      .catch(() => false);
  }

  static async refresh(user: {
    userId: number;
    refreshCookiesDate?: number;
  }): Promise<Nullable<NeteaseUser>> {
    try {
      if (!NeteaseCookie.isLoggedIn()) return null;
      const uid = user.userId;
      let refreshCookiesDate = user.refreshCookiesDate ?? new Date().getDate();
      if (refreshCookiesDate !== new Date().getDate()) {
        await NeteaseCookie.refresh();
        Log.info("refresh cookies");
        refreshCookiesDate = new Date().getDate();
        void RendererIdle.runAsync(async function* () {
          const deviceName = await RendererDevice.deviceName;
          yield;
          if (deviceName) {
            const ok = await _NeteaseUserSource.reportDeviceName(deviceName);
            yield;
            ok && Log.info(`report device name(${deviceName}) success`);
            !ok && Log.error("report device name error");
          } else {
            Log.error("get device name null");
          }
        });
      }

      const [userProfile, userPlaylist, vipInfoResponse] = await Promise.allSettled([
        _NeteaseUserSource.getUserProfile(uid),
        _NeteaseUserSource.getUserPlaylist(uid),
        NeteaseAPIUser.vipInfo({ uid })
      ]);
      const vipInfo = vipInfoResponse.status === "fulfilled" ? vipInfoResponse.value.data : null;
      if (userProfile.status !== "fulfilled" || userPlaylist.status !== "fulfilled") return null;
      if (!userProfile.value || !userPlaylist.value) return null;
      if (vipInfoResponse.status === "rejected") Log.error(vipInfoResponse.reason);

      Log.info("refresh user info success");
      return NeteaseUser.fromNeteaseAPI({
        ...userProfile.value,
        ...userPlaylist.value,
        refreshCookiesDate,
        vipInfo
      });
    } catch (err) {
      Log.error(`refresh user info error: ${err}`);
      return null;
    }
  }

  static async refreshUserPlaylist(user: NeteaseUserModel) {
    if (!NeteaseCookie.isLoggedIn()) return null;
    const playlist = await _NeteaseUserSource.getUserPlaylist(user.userId);
    if (playlist) {
      userStoreSnapshot().updateUser({
        ...user,
        userPlaylists: playlist.userPlaylists.map(NeteasePlaylistSummary.fromNeteaseAPI),
        starPlaylists: playlist.starPlaylists.map(NeteasePlaylistSummary.fromNeteaseAPI),
        likedPlaylist: NeteasePlaylistSummary.fromNeteaseAPI(playlist.likedPlaylist)
      });
    }
  }

  static async cookies(cookies?: Optional<string>) {
    cookies && NeteaseCookie.set(cookies);
    if (NeteaseCookie.isLoggedIn()) {
      const { profile } = await NeteaseAPIUser.account();
      return await _NeteaseUserSource.refresh(profile);
    } else {
      Log.error("no cookies");
      return null;
    }
  }

  static async logout() {
    NeteaseCookie.clearLoggedIn();
    NeteaseAPIAuth.logout().catch((err) => {
      Log.error("logout error", err);
    });
  }

  static vipInfo(uid?: number) {
    if (!uid) return null;
    return NeteaseAPIUser.vipInfo({ uid });
  }
}
