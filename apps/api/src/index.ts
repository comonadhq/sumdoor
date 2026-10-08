import { app } from "./app";

export default {
  port: Number(process.env.PORT ?? 3502),
  fetch: app.fetch,
};
