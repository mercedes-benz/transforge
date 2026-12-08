// Implements legacy signin snapshot.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Capture Sign In Region. */
export async function captureSignInRegion(page, selector, current) {
  const evidence = current();
  if (!evidence) return;
  const region = page.locator(selector);
  if (await region.count() !== 1 || !(await region.isVisible())) return;
  const sensitive = "input,textarea,select,[contenteditable],iframe,canvas,video,img,svg,object,embed";
  if (await region.evaluate((node, selector) => Boolean(node.closest(selector)), sensitive)) return;
  const bounds = await region.boundingBox({ timeout: 2000 });
  if (!bounds || bounds.width > 1024 || bounds.height > 768 || bounds.width < 1 || bounds.height < 1) return;
  const image = await region.screenshot({ type: "png", scale: "css", timeout: 3000,
    style: "* { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; background-image: none !important; } *::before, *::after { content: none !important; }",
    mask: [page.locator(sensitive)], maskColor: "#000" });
  const checked = current();
  if (!checked || checked.document !== evidence.document || checked.address !== evidence.address ||
      image.length > 524288 || image.readUInt32BE(16) > 1024 || image.readUInt32BE(20) > 768) return;
  return { image, navigationAt: evidence.at, document: evidence.document };
}

/** Write Sign In Snapshot. */
export function writeSignInSnapshot(output, { image, navigationAt }) {
  const file = path.join(output, "legacy-signin-vision.png");
  writeFileSync(file + ".next", image, { mode: 0o644, flag: "wx" });
  renameSync(file + ".next", file);
  return { sha256: createHash("sha256").update(image).digest("hex"), navigationAt };
}
