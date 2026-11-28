import { NeteaseCookie } from "./netease-cookie";
import { NeteasePlaylistSummary } from "./netease-playlist-summary";

export class NeteaseUser implements NeteaseUserModel {
  //region fields
  readonly userId;
  readonly refreshCookiesDate;
  readonly profile;
  readonly likedTrackIDs;
  readonly likedPlaylist;
  readonly starPlaylists;
  readonly userPlaylists;
  readonly vipInfo;
  readonly level;
  readonly listenSongs;
  readonly peopleCanSeeMyPlayRecord;

  constructor(props: NeteaseUserModel) {
    this.profile = props.profile;
    this.likedTrackIDs = props.likedTrackIDs;
    this.likedPlaylist = props.likedPlaylist;
    this.starPlaylists = props.starPlaylists;
    this.userPlaylists = props.userPlaylists;
    this.refreshCookiesDate = props.refreshCookiesDate;
    this.userId = props.profile.userId;
    this.vipInfo = props.vipInfo;
    this.level = props.level;
    this.listenSongs = props.listenSongs;
    this.peopleCanSeeMyPlayRecord = props.peopleCanSeeMyPlayRecord;
  }

  //endregion

  copyWith(props: Partial<NeteaseUserModel>) {
    return new NeteaseUser({
      userId: props.userId ?? this.userId,
      profile: props.profile ?? this.profile,
      likedTrackIDs: props.likedTrackIDs ?? this.likedTrackIDs,
      likedPlaylist: props.likedPlaylist ?? this.likedPlaylist,
      starPlaylists: props.starPlaylists ?? this.starPlaylists,
      userPlaylists: props.userPlaylists ?? this.userPlaylists,
      refreshCookiesDate: props.refreshCookiesDate ?? this.refreshCookiesDate,
      vipInfo: props.vipInfo === undefined ? this.vipInfo : props.vipInfo,
      level: props.level ?? this.level,
      listenSongs: props.listenSongs ?? this.listenSongs,
      peopleCanSeeMyPlayRecord: props.peopleCanSeeMyPlayRecord ?? this.peopleCanSeeMyPlayRecord
    });
  }

  get isLoggedIn() {
    return NeteaseCookie.isLoggedIn();
  }

  /**
   * 主会员权益包 \
   * 字段含义与官方客户端一致：`redplus`=黑胶SVIP（isPlusVip）、`associator`=黑胶VIP（isVinylVip）、
   * `musicPackage`=畅听会员（旧称音乐包）、`albumVip`=数字专辑、`voiceBookVip`=有声书 \
   * 官方以 `expireTime > now` 判定是否有效，过期包不算
   * */
  get vipPackages(): NeteaseAPI.NeteaseVipPackage[] {
    const now = Date.now();
    const valid = (pkg: Optional<NeteaseAPI.NeteaseVipPackage>) =>
      pkg && pkg.expireTime > now ? pkg : null;

    return [
      valid(this.vipInfo?.redplus), // 黑胶SVIP
      valid(this.vipInfo?.associator), // 黑胶VIP
      valid(this.vipInfo?.musicPackage), // 畅听会员
      valid(this.vipInfo?.voiceBookVip), // 有声书（附加权益）
      valid(this.vipInfo?.albumVip) // 数字专辑（附加权益）
    ].filter((pkg): pkg is NeteaseAPI.NeteaseVipPackage => pkg !== null);
  }

  /**
   * 是否为生效中的黑胶VIP \
   * 官方把黑胶VIP（vipType 11）与黑胶SVIP都归为 11，畅听会员（原音乐包）是 10 \
   * 该字段由服务端按当前有效期计算，过期用户会回落为 0
   * */
  isVIP() {
    return this.profile.vipType === 11;
  }

  /**
   * 能否收听VIP歌曲 \
   * 官方把黑胶VIP（vipType 11）与黑胶SVIP都归为 11，畅听会员（原音乐包）是 10 \
   * 该字段由服务端按当前有效期计算，过期用户会回落为 0 \
   * vip 可以到高清臻音，svip 母带，音乐包到hi-res（目前是这样）
   * */
  isTrackVip() {
    return this.profile.vipType === 11 || this.profile.vipType === 10;
  }

  get playlistCount() {
    return this.userPlaylists.length + this.starPlaylists.length;
  }

  static fromNeteaseAPI(props: {
    level: number;
    listenSongs: number;
    refreshCookiesDate?: number;
    peopleCanSeeMyPlayRecord: boolean;
    likedPlaylist: NeteaseAPI.NeteasePlaylistSummary;
    vipInfo?: Nullable<NeteaseAPI.NeteaseVipInfoData>;
    starPlaylists: NeteaseAPI.NeteasePlaylistSummary[];
    userPlaylists: NeteaseAPI.NeteasePlaylistSummary[];
    profile: NeteaseAPI.NeteaseUserDetailResponse["profile"];
    likedTrackIDs: {
      checkPoint: number;
      ids: Record<number, boolean>;
    };
  }) {
    props.refreshCookiesDate ??= new Date().getDate();
    return new NeteaseUser({
      userId: props.profile.userId,
      refreshCookiesDate: props.refreshCookiesDate,
      profile: props.profile,
      likedTrackIDs: props.likedTrackIDs,
      likedPlaylist: NeteasePlaylistSummary.fromNeteaseAPI(props.likedPlaylist),
      starPlaylists: props.starPlaylists.map(NeteasePlaylistSummary.fromNeteaseAPI),
      userPlaylists: props.userPlaylists.map(NeteasePlaylistSummary.fromNeteaseAPI),
      vipInfo: props.vipInfo ?? null,
      level: props.level,
      listenSongs: props.listenSongs,
      peopleCanSeeMyPlayRecord: props.peopleCanSeeMyPlayRecord
    });
  }

  static fromObject(user: Optional<NeteaseUserModel>) {
    if (!user) return null;
    return new NeteaseUser({
      ...user,
      vipInfo: user.vipInfo ?? null,
      level: user.level ?? 0,
      listenSongs: user.listenSongs ?? 0,
      peopleCanSeeMyPlayRecord: user.peopleCanSeeMyPlayRecord ?? false
    });
  }

  static get isLoggedIn() {
    return NeteaseCookie.isLoggedIn();
  }

  static isVIP(user: Optional<NeteaseUser | NeteaseUserModel>) {
    return user?.profile?.vipType === 11;
  }

  /** vip 可以到高清臻音，svip 母带，音乐包到hi-res（目前是这样）*/
  static isTrackVip(user: Optional<NeteaseUser | NeteaseUserModel>) {
    return user?.profile?.vipType === 11 || user?.profile?.vipType === 10;
  }
}

export interface NeteaseUserModel {
  level: number;
  userId: number;
  listenSongs: number;
  refreshCookiesDate: number;
  peopleCanSeeMyPlayRecord: boolean;
  likedPlaylist: NeteasePlaylistSummary;
  starPlaylists: NeteasePlaylistSummary[];
  userPlaylists: NeteasePlaylistSummary[];
  vipInfo: Nullable<NeteaseAPI.NeteaseVipInfoData>;
  profile: NeteaseAPI.NeteaseUserDetailResponse["profile"];
  likedTrackIDs: {
    checkPoint: number;
    ids: Record<number, boolean>;
  };
}

/** 100=黑胶VIP、220=畅听会员（旧称音乐包）、300=黑胶SVIP、400=数字专辑、500=有声书 */
export const enum NeteaseVipType {
  VIP = 100,
  MUSIC_PACKAGE = 220,
  SVIP = 300,
  ALBUM_VIP = 400,
  VOICE_BOOK_VIP = 500
}
