import { execFile } from "node:child_process";
import type { ContentType } from "./cinemeta.js";
import { StremioMcpError } from "./errors.js";

/** Hands a `stremio:///` link to the operating system, which passes it to the app. */
export type OpenLink = (link: string) => Promise<void>;

/**
 * The link to a title's page, in the form Stremio's own core builds:
 * `stremio:///detail/<type>/<id>` and, for one episode,
 * `stremio:///detail/series/<id>/<id>:<season>:<episode>`.
 */
export function detailLink(
  id: string,
  type: ContentType,
  season?: number,
  episode?: number,
): string {
  const base = `stremio:///detail/${type}/${encodeURIComponent(id)}`;
  if (type === "series" && season !== undefined && episode !== undefined) {
    return `${base}/${encodeURIComponent(`${id}:${season}:${episode}`)}`;
  }
  return base;
}

/*
 * | Platform | Command that opens a link                     |
 * |----------|-----------------------------------------------|
 * | macOS    | `open <link>`                                 |
 * | Windows  | `rundll32 url.dll,FileProtocolHandler <link>` |
 * | others   | `xdg-open <link>`                             |
 */
function opener(platform: NodeJS.Platform, link: string): [string, string[]] {
  if (platform === "darwin") return ["open", [link]];
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", link]];
  return ["xdg-open", [link]];
}

export const openWithSystem: OpenLink = (link) => {
  if (!link.startsWith("stremio:///")) {
    return Promise.reject(new StremioMcpError("internal", "only stremio:/// links are opened"));
  }
  const [command, args] = opener(process.platform, link);
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error) => {
      if (error) {
        reject(
          new StremioMcpError(
            "upstream",
            "the system could not open the link",
            "Check that the Stremio desktop app is installed on this machine.",
          ),
        );
        return;
      }
      resolve();
    });
  });
};

export { opener as openerCommand };
