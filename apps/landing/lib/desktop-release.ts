import { site } from "./site";

// Pin the evaluated package. GitHub's release order is not preview version order.
export const desktopRelease = {
  tag: "v0.1.0-preview.13",
  file: "LegionCode.Native.Setup-0.1.0-arm64.pkg",
  size: "156.5 MB",
  sha256: "386230d2aff0631c93b55fd2b583ab173654b5d5a0dc5a7bc7b437e0d41554e4",
};

export const desktopReleaseNotes = `${site.desktopReleases}/tag/${desktopRelease.tag}`;
export const desktopInstaller = `${site.desktopReleases}/download/${desktopRelease.tag}/${desktopRelease.file}`;
