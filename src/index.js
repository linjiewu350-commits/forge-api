import { buildApp } from "./app.js";

const port = Number(process.env.PORT || 3333);
const host = process.env.HOST || "127.0.0.1";

const app = await buildApp();
try {
  await app.listen({ port, host });
} catch (err) {
  const e = /** @type {NodeJS.ErrnoException} */ (err);
  if (e.code === "EADDRINUSE") {
    console.error(
      `[forge-api] 端口 ${port} 已被占用（node --watch 会显示 Failed running）。请在仓库根目录执行 npm run dev 以自动选用空闲端口，或设置 PORT=其他数字后再 npm run dev:api`,
    );
  }
  throw err;
}
app.log.info(`Forge API listening on http://${host}:${port}/api/v1/health`);
