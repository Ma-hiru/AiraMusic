namespace NeteaseAPI {
  /** 音乐百科 - 简要信息（/song/wiki/summary） */
  interface NeteaseWikiSummaryResponse extends NeteaseAPIResponse {
    data: NeteaseWikiSummaryData;
  }

  interface NeteaseWikiSummaryData {
    cursor?: string;
    blocks: NeteaseWikiSummaryBlock[];
  }

  interface NeteaseWikiSummaryBlock {
    code: string;
    channel?: string;
    showType?: string;
    creatives?: Nullable<NeteaseWikiSummaryCreative[]>;
  }

  interface NeteaseWikiSummaryCreative {
    /** 区块类型：songTag（曲风）、songBizTag（推荐标签）、language、bpm 等 */
    creativeType?: Nullable<string>;
    uiElement?: Nullable<NeteaseWikiUIElement>;
    resources?: Nullable<NeteaseWikiSummaryResource[]>;
  }

  interface NeteaseWikiSummaryResource {
    /** 资源类型，曲风为 melody_style */
    resourceType?: Nullable<string>;
    uiElement?: Nullable<NeteaseWikiUIElement>;
  }

  interface NeteaseWikiUIElement {
    buttons?: Nullable<NeteaseWikiButton[]>;
    textLinks?: Nullable<NeteaseWikiTextLink[]>;
    mainTitle?: Nullable<NeteaseWikiTitleElement>;
  }

  interface NeteaseWikiButton {
    text?: Nullable<string>;
    imageUrl?: Nullable<string>;
    action?: Nullable<NeteaseWikiAction>;
  }

  interface NeteaseWikiTitleElement {
    title?: Nullable<string>;
    action?: Nullable<NeteaseWikiAction>;
  }

  interface NeteaseWikiAction {
    clickAction?: Nullable<NeteaseWikiClickAction>;
  }

  interface NeteaseWikiClickAction {
    action?: number;
    targetUrl?: Nullable<string>;
  }

  interface NeteaseWikiTextLink {
    url?: Nullable<string>;
    text?: Nullable<string>;
  }

  interface NeteaseUGCSongResponse extends NeteaseAPIResponse {
    message: string;
    data: NeteaseUGCSongData;
  }

  interface NeteaseUGCSongData {
    no: null;
    disc: string;
    company: null;
    songId: number;
    songTags: null;
    mvIds: number[];
    playUrl: string;
    transName: null;
    duration: number;
    language: string;
    songName: string;
    lyricLock: number;
    roleArtists: null;
    originalSong: null;
    noNeedLyric: number;
    publishTime: number;
    lyricContent: string;
    songSubTitle: string;
    forTransLyric: number;
    lyricIsEdited: number;
    originalCover: number;
    transLyricLock: number;
    arrangeArtists: string[];
    transLyricContent: string;
    artistRepVos: {
      area: null;
      desc: null;
      type: null;
      alias: null;
      transName: null;
      artistId: number;
      headPicUrl: null;
      production: null;
      artistName: string;
      avatarPicUrl: null;
    }[];
    lyricArtists: {
      area?: null;
      desc?: null;
      type?: null;
      alias?: null;
      artistId: number;
      transName?: null;
      headPicUrl?: null;
      production?: null;
      artistName: string;
      avatarPicUrl?: null;
    }[];
    composeArtists: {
      area?: null;
      desc?: null;
      type?: null;
      alias?: null;
      artistId: number;
      transName?: null;
      headPicUrl?: null;
      production?: null;
      artistName: string;
      avatarPicUrl?: null;
    }[];
    albumRepVo: {
      type: null;
      company: null;
      language: null;
      songTags: null;
      albumId: number;
      transName: null;
      production: null;
      songRepVos: null;
      albumName: string;
      albumPicUrl: null;
      publishTime: null;
      artistRepVos: null;
      albumSubTitle: null;
    };
  }

  interface NeteaseUGCAlbumResponse extends NeteaseAPIResponse {
    message: string;
    data: NeteaseUGCAlbumData;
  }

  interface NeteaseUGCAlbumData {
    type: string;
    albumId: number;
    company: string;
    transName: null;
    language: string;
    production: null;
    albumName: string;
    albumPicUrl: string;
    albumSubTitle: null;
    publishTime: number;
    songTags: { id?: number; name?: string }[];
    artistRepVos: {
      area?: null;
      desc?: null;
      type?: null;
      alias?: null;
      transName?: null;
      artistId?: number;
      headPicUrl?: null;
      production?: null;
      artistName?: string;
      avatarPicUrl?: null;
    }[];
    songRepVos: {
      no: number;
      mvIds: null;
      disc: string;
      company: null;
      playUrl: null;
      duration: null;
      songId: number;
      lyricLock: null;
      transName: null;
      albumRepVo: null;
      songName: string;
      noNeedLyric: null;
      roleArtists: null;
      lyricArtists: null;
      lyricContent: null;
      originalSong: null;
      forTransLyric: null;
      lyricIsEdited: null;
      originalCover: null;
      publishTime: number;
      arrangeArtists: null;
      composeArtists: null;
      transLyricLock: null;
      language: null | string;
      transLyricContent: null;
      songSubTitle: null | string;
      songTags: {
        id: number;
        name: string;
      }[];
      artistRepVos: {
        area: null;
        desc: null;
        type: null;
        alias: null;
        transName: null;
        artistId: number;
        headPicUrl: null;
        production: null;
        artistName: string;
        avatarPicUrl: null;
      }[];
    }[];
  }
}
