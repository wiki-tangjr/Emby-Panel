# Emby Panel

一个基于 Next.js 的影视订阅运营后台示例，涵盖账号与订阅管理、团队成员、订单、公告、工单、测速及管理界面。项目采用 Next.js App Router、React、TypeScript、Tailwind CSS 与 Prisma，适合作为全栈管理应用的工程实践样例。

## 功能模块

- 管理端与用户中心页面
- 订阅套餐、账号和团队成员管理
- 订单、工单、公告及内容页面
- SQLite 与 Prisma 数据访问层
- 明暗主题和多语言文案
- 密钥、凭据与部署前检查脚本

## 技术栈

- Next.js 16、React 19、TypeScript
- Tailwind CSS 4、Framer Motion
- Prisma 5、SQLite
- ESLint、Node.js 测试

## 本地开发

需要 Node.js 20 或更新版本。首次启动：

```bash
npm install
npx prisma generate
npm run dev
```

开发服务器默认使用 `http://127.0.0.1:5001`。生产构建与常用检查：

```bash
npm run lint
npx tsc --noEmit
npm run build
npm run test:backup-schedule
npm run check:secrets
```

具体脚本以 `package.json` 为准；部分环境检查脚本要求 Python 3。

## 环境配置

请在本地 `.env` 或部署平台设置运行参数，切勿提交真实值。生产环境至少应单独配置数据库连接、强随机 `JWT_SECRET`、`CREDENTIAL_ENCRYPTION_KEY`，并根据启用的功能设置上游服务凭据。密钥应使用密码管理或部署平台的密钥管理功能保存。

应用会在本地创建 SQLite 数据库和备份文件。公开仓库不包含数据库、备份、客户资料、浏览器测试结果、运行日志或部署凭据。请勿使用真实客户数据进行公开演示。

## 安全与部署

生产部署前请阅读源码中的配置说明和 `scripts/` 下的检查脚本，确认密钥已配置、备份路径受限、上游账号获得授权，并完成备份恢复与访问控制验证。此仓库是源代码项目，不包含生产环境或可直接使用的服务账号。

## 许可

本仓库未声明统一开源许可证。发布或再分发前，请核对项目内第三方依赖、字体、图片与其他资源的许可要求。
