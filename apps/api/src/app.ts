import { Hono } from "hono";
import { apiCors } from "./cors";
import { health } from "./routes/health";

export const app = new Hono().use(apiCors(process.env)).route("/", health);
