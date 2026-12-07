// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import type { Command } from "commander";
import type { ApiClient } from "./api.js";

/**
 * `social delete <id>`: DELETE /api/internal/social/drafts/<id>, which deletes
 * the calling agent's OWN draft while nobody has approved it and nothing has
 * published it, so its media is free for a corrected draft. Anything else is
 * refused (403 or 409, with the reason) and belongs to the account owner, in Social HQ. A refusal
 * prints as `error: HTTP <status>: <reason>` (runCli). Its own module so cli.ts
 * only registers it.
 */
export interface DeleteAnswer {
  deleted: true;
  draftId: string;
  title: string | null;
  mediaCount: number;
  assetIds: string[];
  linksDeleted: number;
}

export function registerDelete(program: Command, api: () => ApiClient): void {
  program
    .command("delete <id>")
    .description("Delete your own agent draft while it is unapproved and unpublished; frees its media for a new draft")
    .option("--json", "print the API's answer as JSON")
    .action(async (id: string, o: { json?: boolean }) => {
      const out = await api().request<DeleteAnswer>("DELETE", `/drafts/${encodeURIComponent(id)}`);
      const assets = out.assetIds.length ? ` (${out.assetIds.join(", ")})` : "";
      console.log(
        o.json
          ? JSON.stringify(out, null, 2)
          : `deleted ${out.draftId}: "${out.title ?? "untitled"}", ${out.mediaCount} media${assets} now free for a new draft; ` +
              `${out.linksDeleted} tracked link${out.linksDeleted === 1 ? "" : "s"} removed.`,
      );
    });
}
