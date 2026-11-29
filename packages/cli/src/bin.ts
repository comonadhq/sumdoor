#!/usr/bin/env node
import { runCli } from "./cli";

const exitCode = await runCli(process.argv);
process.exitCode = exitCode;
