namespace NeteaseAPI {
  interface NeteaseUserAccountResponse extends NeteaseAPIResponse {
    account: {
      id: number;
      ban: number;
      type: number;
      status: number;
      vipType: number;
      paidFee: boolean;
      userName: string;
      createTime: number;
      tokenVersion: number;
      baoyueVersion: number;
      donateVersion: number;
      anonimousUser: boolean;
      whitelistAuthority: number;
    };
    profile: {
      city: number;
      experts: null;
      gender: number;
      userId: number;
      anchor: boolean;
      mutual: boolean;
      vipType: number;
      birthday: number;
      djStatus: number;
      expertTags: null;
      nickname: string;
      province: number;
      remarkName: null;
      userName: string;
      userType: number;
      authority: number;
      avatarUrl: string;
      description: null;
      followed: boolean;
      signature: string;
      authStatus: number;
      avatarDetail: null;
      createTime: number;
      accountType: number;
      avatarImgId: number;
      lastLoginIP: string;
      accountStatus: number;
      backgroundUrl: string;
      lastLoginTime: number;
      shortUserName: string;
      authenticated: boolean;
      defaultAvatar: boolean;
      locationStatus: number;
      viptypeVersion: number;
      backgroundImgId: number;
      detailDescription: null;
      authenticationTypes: number;
    };
  }

  interface NeteaseUserDetailResponse extends NeteaseAPIResponse {
    /** 用户等级（成长等级），不是 VIP 等级 */
    level: number;
    pcSign: boolean;
    adValid: boolean;
    newUser: boolean;
    /** 注册天数（村龄），服务端已按月/年折算好，比 profile.createTime 可靠 */
    createDays: number;
    /** 注册时间戳；实测常返回 -1（隐私策略），村龄请优先用 createDays */
    createTime: number;
    /** 累计听歌数 */
    listenSongs: number;
    mobileSign: boolean;
    recallUser: boolean;
    peopleCanSeeMyPlayRecord: boolean;
    profileVillageInfo: {
      title: number;
      targetUrl: string;
      imageUrl: null | string;
    };
    userPoint: {
      status: number;
      userId: number;
      balance: number;
      version: number;
      updateTime: number;
      blockBalance: number;
    };
    bindings: {
      id: number;
      url: string;
      type: number;
      userId: number;
      expired: boolean;
      expiresIn: number;
      tokenJsonStr: null;
      bindingTime: number;
      refreshTime: number;
    }[];
    profile: {
      city: number;
      cCount: number;
      gender: number;
      sCount: number;
      userId: number;
      experts: object;
      /** 关注数 */
      follows: number;
      mutual: boolean;
      /** 0=非会员、10=畅听会员（原音乐包）、11=黑胶VIP（含 SVIP） */
      vipType: number;
      birthday: number;
      djStatus: number;
      expertTags: null;
      followTime: null;
      nickname: string;
      province: number;
      remarkName: null;
      userType: number;
      authority: number;
      avatarUrl: string;
      followed: boolean;
      /** 粉丝数 */
      followeds: number;
      followMe: boolean;
      sDJPCount: number;
      signature: string;
      artistIdentity: [];
      authStatus: number;
      avatarDetail: null;
      blacklist: boolean;
      /** 注册时间戳；他人资料常为 -1，村龄请用响应的 createDays */
      createTime: number;
      /** 动态数 */
      eventCount: number;
      newFollows: number;
      avatarImgId: number;
      description: string;
      inBlacklist: boolean;
      accountStatus: number;
      backgroundUrl: string;
      /** 歌单数（不含「我喜欢的音乐」） */
      playlistCount: number;
      avatarImgIdStr: string;
      defaultAvatar: boolean;
      backgroundImgId: number;
      detailDescription: string;
      /** 收藏的歌单数 */
      allSubscribedCount: number;
      backgroundImgIdStr: string;
      /** 自己歌单被收藏的次数 */
      playlistBeSubscribedCount: number;
      privacyItemUnlimit: {
        age: boolean;
        area: boolean;
        gender: boolean;
        college: boolean;
        villageAge: boolean;
      };
    };
  }

  /** 100=黑胶VIP、220=畅听会员（旧称音乐包）、300=黑胶SVIP、400=数字专辑、500=有声书 */
  const enum VipType {
    VIP = 100,
    MUSIC_PACKAGE = 220,
    SVIP = 300,
    ALBUM_VIP = 400,
    VOICE_BOOK_VIP = 500
  }

  /** 单个 VIP 权益包 */
  interface NeteaseVipPackage {
    /** 权益包类型：100=黑胶VIP、220=畅听会员（旧称音乐包）、300=黑胶SVIP、400=数字专辑、500=有声书 */
    vipCode: VipType;
    /** 等级，0 表示未开通 */
    vipLevel: number;
    /** 到期时间，毫秒时间戳；0 表示未开通 */
    expireTime: number;
    iconUrl: Nullable<string>;
    dynamicIconUrl: Nullable<string>;
    /** 是否连续包月 */
    isSign: boolean;
    isSignIap: boolean;
    isSignDeduct: boolean;
    isSignIapDeduct: boolean;
  }

  /**
   * `/vip/info` 的 data \
   * 返回结构随「查自己 / 查他人」而不同，两组字段都可能缺失，统一按可选处理
   */
  interface NeteaseVipInfoData {
    //region 查他人（及部分场景查自己）时的红 V 标识
    /** 红 V 等级，0 表示未开通；查自己时不下发 */
    redVipLevel?: number;
    /** 连续包年数，-1 表示非连续包年 */
    redVipAnnualCount?: number;
    redVipLevelIcon?: Nullable<string>;
    redVipDynamicIconUrl?: Nullable<string>;
    redVipDynamicIconUrl2?: Nullable<string>;
    //endregion
    //region 查自己时下发的各权益包
    /** 黑胶VIP（官方内部名 Vinyl，vipCode 100） */
    associator?: NeteaseVipPackage;
    /** 畅听会员，旧称音乐包（vipCode 220） */
    musicPackage?: NeteaseVipPackage;
    /** 黑胶SVIP（官方内部名 VipPlus，vipCode 300） */
    redplus?: NeteaseVipPackage;
    /** 数字专辑（vipCode 400） */
    albumVip?: NeteaseVipPackage;
    /** 有声书（vipCode 500） */
    voiceBookVip?: NeteaseVipPackage;
    //endregion
    //region `/vip/info/v2`（client 版接口）额外字段
    now?: number;
    userId?: number;
    relationType?: number;
    oldCacheProtocol?: boolean;
    relationOtherUserId?: number;
    relationOtherUserRedVipExpireTime?: number;
    //endregion
  }

  interface NeteaseVipInfoResponse extends NeteaseAPIResponse {
    message: string;
    data: NeteaseVipInfoData;
  }
}
