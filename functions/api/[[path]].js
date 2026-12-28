/**
 * Pages Functions：只负责把 /api/* 转发给后端 Worker（gift-h5-api）。
 * 静态页面由 Pages 直接托管，这里不碰。
 */
export const onRequest = async (context) => {
  return context.env.API.fetch(context.request)
}
