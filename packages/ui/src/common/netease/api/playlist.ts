import { apiRequest } from "@/common/netease/api/request";

export default class _NeteasePlaylistAPI {
  /**
   * 获取歌单详情
   * @desc 歌单能看到歌单名字, 但看不到具体歌单内容 , 调用此接口 , 传入歌单 id, 可以获取对应歌单内的所有的音乐(未登录状态只能获取不完整的歌单,登录后是完整的)，
   * @return 返回的trackIds是完整的，tracks 则是不完整的，可拿全部 trackIds 请求一次 song/detail 接口
   * 获取所有歌曲的详情 (https://github.com/Binaryify/NeteaseCloudMusicApi/issues/452)
   * @param  id 歌单 id
   * @param s 歌单最近的 s 个收藏者, 默认为8
   * @param signal
   */
  static detail(id: number, signal?: AbortSignal, s?: number) {
    return apiRequest<any, NeteaseAPI.NeteasePlaylistDetailResponse>({
      url: "/playlist/detail",
      params: { id, s, timestamp: Date.now() },
      signal
    });
  }

  /** 歌单更新播放量 */
  static updatePlaycount(id: number) {
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/update/playcount",
      params: { id, timestamp: Date.now() }
    });
  }

  /**
   * 更新歌单信息
   * */
  static async updateInfo(
    params: {
      id: number;
      desc?: string;
      name?: string;
      /** 多个用 `;` 隔开,只能用官方规定标签 */
      tags?: string | string[];
    },
    signal?: AbortSignal
  ) {
    const data = Array.isArray(params.tags) ? { ...params, tags: params.tags.join(";") } : params;
    const result = await apiRequest<
      any,
      NeteaseAPI.NeteaseAPIResponse & { failed: string[]; updated: string[] }
    >({
      url: "/playlist/update",
      method: "post",
      params: { timestamp: Date.now() },
      data,
      signal
    });
    if (result.code !== 200) throw new Error(result.message || result.msg || "歌单更新失败");
    return result;
  }

  /** 调整歌单顺序
   * @desc 登录后调用此接口,可以根据歌单 id 顺序调整歌单顺序
   * */
  static updateOrder(pid: number, ids: number[]) {
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/song/order/update",
      params: {
        pid,
        ids: `[${ids.join(",")}]`,
        timestamp: Date.now()
      }
    });
  }

  /** 歌单封面上传 */
  static updateCover(
    id: number,
    image: Blob | File,
    params?: {
      /** 图片尺寸,默认为 300 */
      imgSize?: number;
      /** 水平裁剪偏移,方形图片可不传,默认为 0 */
      imgX?: number;
      /** imgY : 垂直裁剪偏移,方形图片可不传,默认为 0 */
      imgY?: number;
    }
  ) {
    const data = new FormData();
    data.append("imgFile", image);
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/cover/update",
      method: "post",
      params: { id, timestamp: Date.now(), ...params },
      data
    });
  }

  /**
   * 歌单分类
   * @desc 调用此接口,可获取歌单分类,包含 category 信息
   */
  static category() {
    return apiRequest<never, NeteaseAPI.NeteasePlaylistCatlistResponse>("/playlist/catlist");
  }

  /** 热门歌单分类 */
  static categoryHot() {
    return apiRequest<never, NeteaseAPI.NeteaseAPIResponse>("/playlist/hot");
  }

  /** 精品歌单标签列表 */
  static categoryHighQuality() {
    return apiRequest<never, NeteaseAPI.NeteaseAPIResponse>("/playlist/highquality/tags");
  }

  /**
   * 收藏/取消收藏歌单
   * @desc 调用此接口, 传入类型和歌单 id 可收藏歌单或者取消收藏歌单
   */
  static star(
    params: {
      /** 歌单 id */
      id: number;
      /** 类型,`1:收藏`,`2:取消收藏` */
      t: 1 | 2;
    },
    signal?: AbortSignal
  ) {
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/subscribe",
      params: {
        ...params,
        timestamp: Date.now()
      },
      signal
    });
  }

  /**
   * 删除歌单
   * @desc 调用此接口 , 传入歌单id可删除歌单
   * @param id 歌单id,可多个,用逗号隔开
   */
  static delete(id: number | string | number[], signal?: AbortSignal) {
    if (Array.isArray(id)) id = id.join(",");
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/delete",
      params: { id, timestamp: Date.now() },
      signal
    });
  }

  /**
   * 新建歌单
   * @desc 调用此接口 , 传入歌单名字可新建歌单
   */
  static create(
    params: {
      /** 歌单名 */
      name: string;
      /** 是否设置为隐私歌单，默认否，传`10`则设置成隐私歌单 */
      privacy?: 10;
      /** 歌单类型,默认`NORMAL`,传 `VIDEO`则为视频歌单 */
      type?: "VIDEO" | "NORMAL";
    },
    signal?: AbortSignal
  ) {
    params.type ||= "NORMAL";
    return apiRequest<
      any,
      NeteaseAPI.NeteaseAPIResponse & { playlist: NeteaseAPI.NeteasePlaylistSummary }
    >({
      url: "/playlist/create",
      params: { ...params, timestamp: Date.now() },
      signal
    });
  }

  /**
   * 公开隐私歌单
   * @desc 将当前用户的隐私歌单公开。仅支持单向操作
   * @param id 歌单 id
   */
  static setPublic(id: number) {
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/privacy",
      params: { id, timestamp: Date.now() }
    });
  }

  /**
   * 对歌单添加或删除歌曲
   * @desc 调用此接口 , 可以添加歌曲到歌单或者从歌单删除某首歌曲 ( 需要登录 )
   */
  static modify(
    data: {
      /** 从歌单增加单曲为 `add`, 删除为 `del` */
      op: "add" | "del";
      /** 歌单 id */
      pid: number;
      /** 歌曲 id,可多个,用逗号隔开 */
      tracks: number | string | number[];
    },
    signal?: AbortSignal
  ) {
    if (Array.isArray(data.tracks)) data.tracks = data.tracks.join(",");
    return apiRequest<
      any,
      NeteaseAPI.NeteaseAPIResponseNew & {
        body: {
          code: number;
        };
      }
    >({
      url: "/playlist/tracks",
      method: "POST",
      params: { timestamp: Date.now() },
      data: data,
      signal
    });
  }

  /**
   * 心动模式/智能播放
   * @desc 登录后调用此接口 , 可获取心动模式/智能播放列表 必选参数 : id :
   */
  static intelligence(
    params: {
      /** 歌曲 id */
      id: number;
      /** 歌单 id */
      pid: number;
      /** 要开始播放的歌曲的 id (可选参数) */
      sid?: number;
    },
    signal?: AbortSignal
  ) {
    return apiRequest<any, NeteaseAPI.NeteasePlaylistIntelligenceResponse>({
      url: "/playmode/intelligence/list",
      params,
      signal
    });
  }

  /**
   * 歌单收藏者
   * @desc 调用此接口 , 传入歌单 id 可获取歌单的所有收藏者
   * */
  static subscribers(params: {
    /** 歌单id */
    id: number;
    /** 取出评论数量 , 默认为 20 */
    limit?: number;
    /** 偏移数量 , 用于分页 , 如 :( 评论页数 -1)*20, 其中 20 为 limit 的值 */
    offset?: number;
  }) {
    return apiRequest<never, NeteaseAPI.NeteaseAPIResponse>({
      url: "/playlist/subscribers",
      params: { ...params, timestamp: Date.now() }
    });
  }

  /**
   * 相关歌单
   * @desc 调用此接口, 传入歌单 id, 获取相关歌单推荐
   * */
  static relative(id: number, signal?: AbortSignal) {
    return apiRequest<never, NeteaseAPI.NeteaseRelatedPlaylistResponse>({
      url: "/playlist/detail/rcmd/get",
      params: { id },
      signal
    });
  }

  /** 获取相似歌单 */
  static similar(id: number, signal?: AbortSignal) {
    return apiRequest<any, NeteaseAPI.NeteaseAPIResponse>({
      url: "/simi/playlist",
      params: { id },
      signal
    });
  }

  /**
   * 推荐歌单
   * @desc 调用此接口 , 可获取推荐歌单
   */
  static recommend(
    /** 取出数量 , 默认为 30 (不支持 offset) */
    limit?: number,
    signal?: AbortSignal
  ) {
    return apiRequest<any, NeteaseAPI.NeteaseRecommendPlaylistResponse>({
      url: "/personalized",
      params: { limit, timestamp: Date.now() },
      signal
    });
  }

  /**
   * 获取每日推荐歌单
   * @desc 调用此接口 , 可获得每日推荐歌单 ( 需要登录 )
   */
  static recommendDaily() {
    return apiRequest<any, NeteaseAPI.NeteaseDailyRecommendPlaylistResponse>({
      url: "/recommend/resource",
      params: { timestamp: Date.now() }
    });
  }

  /**
   * 歌单 (网友精选碟)
   * @desc 调用此接口 , 可获取网友精选碟歌单
   */
  static recommendTop(
    params: {
      /** 可选值为 'new' 和 'hot', 分别对应最新和最热 , 默认为 'hot' */
      order: "hot" | "new";
      /** tag, 比如 " 华语 "、" 古风 " 、" 欧美 "、" 流行 ", 默认为 "全部",可从歌单分类接口获取(/playlist/catlist) */
      cat: string;
      /** 取出歌单数量 , 默认为 50 */
      limit?: number;
      /** 偏移数量 , 用于分页 , 如 :( 页数 -1)*50, 其中 50 为 limit 的值 */
      offset?: number;
    },
    signal?: AbortSignal
  ): Promise<NeteaseAPI.NeteaseTopPlaylistResponse> {
    return apiRequest({
      url: "/top/playlist",
      method: "get",
      params,
      signal
    });
  }

  /** 获取精品歌单 */
  static recommendHighQuality(params: {
    /** 比如 " 华语 "、" 古风 " 、" 欧美 "、" 流行 ", 默认为 "全部",可从精品歌单标签列表接口获取(/playlist/highquality/tags) */
    cat: string;
    /** 取出歌单数量 , 默认为 50 */
    limit: number;
    /** 分页参数,取上一页最后一个歌单的 updateTime 获取下一页数据 */
    before: number;
  }) {
    return apiRequest<any, NeteaseAPI.NeteaseHighQualityPlaylistsResponse>({
      url: "/top/playlist/highquality",
      params
    });
  }
}
