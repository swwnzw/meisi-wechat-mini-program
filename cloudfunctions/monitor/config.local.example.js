// 本地配置（已 gitignore，不会进公开仓库）：企业微信群机器人 webhook
// 获取方式：企业微信 → 目标群 → 右上角「…」→ 群机器人 → 添加 → 复制 Webhook 地址
// 也可改用云函数环境变量 WECOM_WEBHOOK（云开发控制台 → 云函数 → monitor → 函数配置 → 环境变量）
module.exports = {
  webhook: ''
}
