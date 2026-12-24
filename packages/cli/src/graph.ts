import { serveGraph, type Deployment } from "@notation/core";
import { compile } from "./compile";
import { redirectStdoutToStderr } from "./stdio";

/** Runs `serveGraph` on stdin and stdout. Other output goes to stderr. */
export async function graph(deployment: Deployment) {
  const { write, restore } = redirectStdoutToStderr();
  try {
    await compile(deployment);
    await serveGraph(deployment, { input: process.stdin, write });
  } finally {
    restore();
  }
}
