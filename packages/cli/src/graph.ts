import { serveGraph, type Deployment } from "@notation/core";
import { compile } from "./compile";
import { redirectStdoutToStderr } from "./stdio";

/** Runs `serveGraph` on stdin and stdout. Other output goes to stderr. */
export async function graph(deployment: Deployment, build = true) {
  const { write, restore } = redirectStdoutToStderr();
  try {
    if (build) {
      await compile(deployment);
    }
    await serveGraph(deployment, { input: process.stdin, write });
  } finally {
    restore();
  }
}
