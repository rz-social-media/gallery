"use client";
import { createCRC32, createSHA256 } from "hash-wasm";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

const API = "https://rz-gallery-media-api.galfadlon2.workers.dev",
  // Public gallery links: clean URLs with per-gallery link previews (cloudflare/_worker.js).
  SITE = "https://rz-gallery.pages.dev",
  BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
type Media = {
  id: string;
  type: "photo" | "video";
  title: string;
  alt: string;
  url?: string;
  originalKey: string;
  playbackId?: string;
  assetId?: string;
  posterUrl?: string;
  posterPosition?: string;
  posterZoom?: number;
  ratio?: number;
  filename: string;
  sha256?: string;
  crc32?: number;
  size?: number;
  raw?: boolean;
  folderId?: string;
};
// Optional sub-folders (DAY 1, DAY 2…), one list for films, photos and raw.
// Once a gallery has folders it has at least two, and every file is in one.
type Folder = {
  id: string;
  name: string;
  coverUrl?: string;
  coverPosition?: string;
  coverZoom?: number;
  featuredVideoId?: string;
};
type QueueItem = {
  id: string;
  name: string;
  size: number;
  kind: "photo" | "film";
  status: "queued" | "uploading" | "processing" | "done" | "skipped" | "failed";
  progress: number;
  error?: string;
  raw?: boolean;
};

type Gallery = {
  slug: string;
  kind?: "wedding" | "business";
  title?: string;
  partnerOne: string;
  partnerTwo: string;
  location: string;
  weddingDate: string;
  note: string;
  published: boolean;
  publishPending?: boolean;
  updatedAt?: string;
  previewToken?: string;
  deletedAt?: string;
  computerCoverUrl?: string;
  phoneCoverUrl?: string;
  computerCoverPosition?: string;
  phoneCoverPosition?: string;
  computerCoverZoom?: number;
  phoneCoverZoom?: number;
  shareImageUrl?: string;
  shareImageFor?: string;
  // Links this gallery had before; its files stay in their storage folders.
  formerSlugs?: string[];
  featuredVideoId?: string;
  folders?: Folder[];
  media: Media[];
};
const blank = (): Gallery => ({
  slug: "",
  partnerOne: "",
  partnerTwo: "",
  location: "",
  weddingDate: "",
  note: "",
  published: false,
  media: [],
});
const slugify = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
// Galleries without a kind are weddings. Business galleries use one title instead of two names.
const isBusiness = (g: Pick<Gallery, "kind">) => g.kind === "business";
const galleryName = (g: Gallery) =>
  isBusiness(g) ? g.title || "" : [g.partnerOne, g.partnerTwo].filter(Boolean).join(" & ");
const hasName = (g: Gallery) =>
  isBusiness(g) ? Boolean(g.title?.trim()) : Boolean(g.partnerOne && g.partnerTwo);
const titleSlug = (title: string) => {
  if (!title.trim()) return "";
  const latin = slugify(title);
  if (latin.length >= 3) return latin;
  // Hebrew-only titles slugify to nothing; a stable hash keeps the link deterministic.
  let hash = 0;
  for (const char of title.trim()) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return `omni-${hash.toString(36)}`;
};
const gallerySlug = (g: Gallery) =>
  g.slug || (isBusiness(g) ? titleSlug(g.title || "") : slugify(`${g.partnerOne}-${g.partnerTwo}`));
// Why a gallery with folders can't be published yet, if anything.
function folderIssue(g: Gallery) {
  const folders = g.folders || [];
  if (!folders.length) return "";
  if (folders.length < 2) return "Folders need at least two folders";
  if (folders.some((folder) => !folder.name.trim())) return "Name every folder";
  const ids = new Set(folders.map((folder) => folder.id)),
    unsorted = g.media.filter((item) => !ids.has(item.folderId || "")).length;
  return unsorted ? `${unsorted} ${unsorted === 1 ? "file is" : "files are"} not in a folder yet` : "";
}
const brandQuery = (g: Gallery) => (isBusiness(g) ? "&brand=omni" : "");

export default function Manager() {
  const [code, setCode] = useState(""),
    [ready, setReady] = useState(false),
    [rows, setRows] = useState<Gallery[]>([]),
    [active, setActive] = useState<Gallery | null>(null),
    [openMenu, setOpenMenu] = useState<string | null>(null),
    [trashRows, setTrashRows] = useState<Gallery[]>([]),
    [showTrash, setShowTrash] = useState(false),
    [analytics, setAnalytics] = useState<Record<string, { view: number; play: number; download: number }>>({}),
    [quickPreview, setQuickPreview] = useState<Gallery | null>(null),
    [quickPreviewMode, setQuickPreviewMode] = useState<"computer" | "phone">("computer"),
    [coverGallery, setCoverGallery] = useState<Gallery | null>(null),
    [quickCoverField, setQuickCoverField] = useState<"computerCoverUrl" | "phoneCoverUrl">("computerCoverUrl"),
    [coverUploading, setCoverUploading] = useState(false),
    [dashboardAction, setDashboardAction] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  useEffect(() => {
    const saved = sessionStorage.getItem("rz-admin-code");
    if (saved) login(saved);
  }, []);
  const auth = (value = code) => ({ Authorization: `Bearer ${value}` });
  async function call(path: string, init?: RequestInit, value = code) {
    const response = await fetch(API + path, {
      ...init,
      signal: init?.signal || AbortSignal.timeout(20000),
      headers: { ...auth(value), ...(init?.headers || {}) },
    }).catch((error) => {
      if (error?.name === "TimeoutError")
        throw new Error("The server is taking too long to respond. Check the connection and try again.");
      throw error;
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(
        response.status === 401
          ? "Invalid access code"
          : data.error || data.issues?.join(" · ") || "Request failed",
      );
    return data;
  }
  async function login(value: string) {
    setBusy(true);
    setNotice("");
    try {
      const list = await call("/api/galleries", undefined, value);
      setCode(value);
      sessionStorage.setItem("rz-admin-code", value);
      setRows(list);
      void loadAnalytics(list, value);
      void backfillShareImages(list, value);
      setReady(true);
    } catch (e) {
      setNotice((e as Error).message);
    }
    setBusy(false);
  }
  async function load() {
    const list = await call("/api/galleries");
    setRows(list);
    void loadAnalytics(list);
    void backfillShareImages(list);
  }
  // Galleries not opened since the preview format changed still lack a 4:3
  // preview image; make them here so every WhatsApp link looks right.
  const backfilling = useRef(false),
    editing = useRef(false);
  editing.current = Boolean(active);
  async function backfillShareImages(list: Gallery[], value = code) {
    if (backfilling.current) return;
    backfilling.current = true;
    try {
      for (const gallery of list) {
        const spec = shareSpec(gallery);
        if (!gallery.slug || !spec.cover || gallery.shareImageFor === spec.key) continue;
        if (editing.current) return; // the editor makes its own, and owns the gallery while open
        try {
          const image = await renderShareImage(spec.cover, spec.position, spec.zoom),
            sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await image.arrayBuffer())))
              .map((byte) => byte.toString(16).padStart(2, "0"))
              .join("");
          const upload = await call(
            "/api/uploads",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ coupleSlug: gallery.slug, filename: "share-preview.jpg", contentType: "image/jpeg", kind: "photo-web", sha256 }),
            },
            value,
          );
          if (!upload.exists) {
            const put = await fetch(upload.uploadUrl, { method: "PUT", headers: { "Content-Type": upload.contentType }, body: image });
            if (!put.ok) continue;
          }
          if (editing.current) return;
          await call(
            `/api/galleries/${gallery.slug}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...gallery, shareImageUrl: `${API}/media/${upload.key}`, shareImageFor: spec.key }),
            },
            value,
          );
        } catch {
          // Skip this one; it is retried the next time the dashboard loads.
        }
      }
    } finally {
      backfilling.current = false;
    }
  }
  async function loadAnalytics(galleries: Gallery[], value = code) {
    const entries = await Promise.all(
      galleries.map(async (gallery) => {
        try {
          return [gallery.slug, await call(`/api/analytics/${gallery.slug}`, undefined, value)] as const;
        } catch {
          return [gallery.slug, { view: 0, play: 0, download: 0 }] as const;
        }
      }),
    );
    setAnalytics(Object.fromEntries(entries));
  }
  async function openQuickPreview(gallery: Gallery) {
    setDashboardAction(`preview:${gallery.slug}`);
    try {
    const updated = gallery.previewToken
      ? gallery
      : { ...gallery, previewToken: crypto.randomUUID() };
    if (!gallery.previewToken) {
      await call(`/api/galleries/${gallery.slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated),
      });
      setRows((current) => current.map((item) => item.slug === gallery.slug ? updated : item));
    }
    setQuickPreview(updated);
    } finally {
      setDashboardAction("");
    }
  }
  async function applyQuickCover(url: string) {
    if (!coverGallery) return;
    const updated = { ...coverGallery, [quickCoverField]: url };
    const saved = await call(`/api/galleries/${coverGallery.slug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updated),
    });
    setRows((current) => current.map((item) => item.slug === saved.slug ? saved : item));
    setCoverGallery(saved);
    setNotice("Cover updated");
    window.setTimeout(() => setNotice(""), 1800);
  }
  async function uploadQuickCover(file: File) {
    if (!coverGallery || !file.type.startsWith("image/")) return;
    setCoverUploading(true);
    try {
      const web = await resize(file);
      const hash = await createSHA256();
      hash.init();
      hash.update(new Uint8Array(await web.arrayBuffer()));
      const sha256 = hash.digest("hex");
      const prepared = await call("/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          coupleSlug: coverGallery.slug,
          filename: `${file.name}.cover.jpg`,
          contentType: web.type || "image/jpeg",
          kind: "photo-web",
          sha256,
        }),
      });
      if (!prepared.exists) {
        const uploaded = await fetch(prepared.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": prepared.contentType },
          body: web,
        });
        if (!uploaded.ok) throw new Error("Cover upload failed");
      }
      await applyQuickCover(`${API}/media/${prepared.key}`);
    } catch (error) {
      alert((error as Error).message);
    } finally {
      setCoverUploading(false);
    }
  }
  async function openTrash() {
    setDashboardAction("trash");
    try {
      setTrashRows(await call("/api/trash"));
      setShowTrash(true);
    } finally {
      setDashboardAction("");
    }
  }
  async function restoreGallery(gallery: Gallery) {
    setDashboardAction(`restore:${gallery.slug}`);
    try {
      await call(`/api/galleries/${gallery.slug}/restore`, { method: "POST" });
      setTrashRows((current) => current.filter((item) => item.slug !== gallery.slug));
      await load();
    } finally {
      setDashboardAction("");
    }
  }
  async function save(g: Gallery, published: boolean) {
    const slug = gallerySlug(g);
    if (!slug) return setNotice(isBusiness(g) ? "Add the gallery name first" : "Add both names first");
    const folderProblem = published && folderIssue(g);
    if (folderProblem) return setNotice(folderProblem);
    setBusy(true);
    setNotice("");
    try {
      let nextGallery = { ...g, slug, published, publishPending: false };
      if (published) {
        const media = [...nextGallery.media];
        for (let index = 0; index < media.length; index++) {
          const item = media[index];
          if (item.type !== "video" || item.assetId) continue;
          const created = await call("/api/videos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              originalKey: item.originalKey,
              title: item.title || (isBusiness(g) ? "Film" : "Wedding film"),
              coupleSlug: item.originalKey?.split("/")[1] || slug,
              ...(item.raw ? { raw: true } : {}),
            }),
          });
          media[index] = { ...item, assetId: created.assetId };
          nextGallery = { ...nextGallery, media: [...media] };
          await call(`/api/galleries/${slug}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...nextGallery, published: g.published }),
          });
        }
        nextGallery = { ...nextGallery, media };
        if (media.some((item) => item.type === "video" && !item.playbackId)) {
          const draft = { ...nextGallery, published: false, publishPending: true };
          const saved = await call(`/api/galleries/${slug}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
          });
          setActive(saved);
          setNotice("Films are processing. Publishing will finish automatically.");
          setBusy(false);
          return;
        }
        await call(`/api/galleries/${slug}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...nextGallery, published: false }),
        });
        try {
          await call(`/api/galleries/${slug}/health`);
        } catch (error) {
          throw new Error(`Health check failed: ${(error as Error).message}`);
        }
      }
      const saved = await call(`/api/galleries/${slug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextGallery),
      });
      setActive(saved);
      setNotice(published ? "Published successfully" : "Draft saved");
    } catch (e) {
      setNotice((e as Error).message);
    }
    setBusy(false);
  }
  async function resetStats(gallery: Gallery) {
    if (!window.confirm(`Reset views, plays and downloads for ${galleryName(gallery)} to 0? Nothing else in the gallery changes. This can't be undone.`))
      return;
    try {
      await call(`/api/analytics/${gallery.slug}`, { method: "DELETE" });
      setAnalytics((current) => ({ ...current, [gallery.slug]: { view: 0, play: 0, download: 0 } }));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not reset the stats. Try again.");
    }
  }
  async function deleteFromDashboard(gallery: Gallery) {
    const names = galleryName(gallery);
    if (
      !window.confirm(
        `Move ${names}'s gallery to Trash? You can restore it for 30 days.`,
      )
    )
      return;
    try {
      setDashboardAction(`delete:${gallery.slug}`);
      await call(`/api/galleries/${gallery.slug}`, { method: "DELETE" });
      setRows((current) =>
        current.filter((item) => item.slug !== gallery.slug),
      );
    } catch (error) {
      alert((error as Error).message);
    } finally {
      setDashboardAction("");
    }
  }
  async function copyGalleryUrl(gallery: Gallery) {
    if (!gallery.published) return;
    const shareUrl = `${SITE}/${encodeURIComponent(gallery.slug)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setNotice("Gallery URL copied");
      setOpenMenu(null);
      window.setTimeout(() => setNotice(""), 2200);
    } catch {
      window.prompt("Copy gallery URL", shareUrl);
    }
  }
  if (!ready)
    return (
      <main className="gm-login">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            login(code);
          }}
        >
          <b className="gm-seal">RZ</b>
          <small>Private workspace</small>
          <h1>Gallery Manager</h1>
          <p>Upload, organize and deliver every wedding story.</p>
          <label>
            Access code
            <input
              type="password"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoFocus
            />
          </label>
          {notice && <em>{notice}</em>}
          <button>{busy ? "Connecting…" : "Open manager"}</button>
        </form>
      </main>
    );
  if (active)
    return (
      <Editor
        gallery={active}
        change={setActive}
        close={() => {
          setActive(null);
          load();
        }}
        save={save}
        busy={busy}
        notice={notice}
        code={code}
      />
    );
  return (
    <main className="gm">
      <header>
        <div className="gm-brand">
          <b className="gm-seal">RZ</b>
          <strong>Gallery Manager</strong>
        </div>
        <button
          onClick={() => {
            sessionStorage.removeItem("rz-admin-code");
            setReady(false);
          }}
        >
          Sign out
        </button>
      </header>
      <section className="gm-dash">
        <div className="gm-title">
          <div>
            <small>Your galleries</small>
            <h1>
              Every story,
              <br />
              <i>ready to share.</i>
            </h1>
          </div>
          <div className="gm-title-actions">
            <button className="gm-ghost" onClick={() => void openTrash()}><GmIcon name="trash" /> Trash</button>
            <button className="primary" onClick={() => setActive(blank())}><GmIcon name="plus" /> New gallery</button>
          </div>
        </div>
        {showTrash && (
          <section className="trash-panel">
            <div><h2>Recently deleted</h2><button onClick={() => setShowTrash(false)}>Close</button></div>
            <p>Galleries are permanently deleted after 30 days.</p>
            {trashRows.length === 0 ? <p>Trash is empty.</p> : trashRows.map((gallery) => (
              <article key={gallery.slug}>
                <span>{galleryName(gallery)}</span>
                <small>{gallery.deletedAt ? new Date(gallery.deletedAt).toLocaleDateString() : ""}</small>
                <button onClick={() => void restoreGallery(gallery)}>Restore</button>
              </article>
            ))}
          </section>
        )}
        <div className="gm-grid">
          {rows.length === 0 && (
            <div className="gm-empty">
              <b className="gm-seal">RZ</b>
              <h2>No galleries yet</h2>
              <p>Create the first gallery, add the couple's names, then drop in their photos and films.</p>
              <button className="primary" onClick={() => setActive(blank())}><GmIcon name="plus" /> New gallery</button>
            </div>
          )}
          {rows.map((g) => {
            const coverUrl =
              g.computerCoverUrl ||
              g.phoneCoverUrl ||
              g.media.find((x) => x.type === "photo")?.url ||
              g.media.find((x) => x.type === "video")?.posterUrl;
            return (
              <article className="gm-card" key={g.slug}>
                <button
                  className="gm-card-open"
                  onClick={() => setActive(g)}
                >
                  <div>
                    {coverUrl && <img src={coverUrl} alt="" />}
                    <span>{g.published ? "Live" : "Draft"}</span>
                  </div>
                  <h2>
                    {isBusiness(g) ? g.title : <>{g.partnerOne} <i>&</i> {g.partnerTwo}</>}
                  </h2>
                  <p>{isBusiness(g) && <b className="gm-kind-tag">Business</b>}{g.location || "Location not added"}</p>
                  <small className="gm-card-stats">
                    {analytics[g.slug]?.view || 0} views · {analytics[g.slug]?.play || 0} plays · {analytics[g.slug]?.download || 0} downloads
                  </small>
                </button>
                <button className="gm-quick-preview" onClick={() => void openQuickPreview(g)}>
                  <GmIcon name="eye" /> Preview
                </button>
                <div className="gm-card-menu">
                  <button
                    className="gm-card-menu-trigger"
                    onClick={() =>
                      setOpenMenu((current) =>
                        current === g.slug ? null : g.slug,
                      )
                    }
                    aria-label={`Actions for ${galleryName(g)}`}
                    aria-expanded={openMenu === g.slug}
                  >
                    <GmIcon name="more" />
                  </button>
                  {openMenu === g.slug && (
                    <div className="gm-card-menu-popover">
                      <button
                        disabled={!g.published}
                        onClick={() => void copyGalleryUrl(g)}
                        title={g.published ? "Copy gallery URL" : "Publish the gallery first"}
                      >
                        <GmIcon name="link" /> Copy URL
                      </button>
                      <button onClick={() => { setOpenMenu(null); void openQuickPreview(g); }}>
                        <GmIcon name="eye" /> Quick preview
                      </button>
                      <button onClick={() => { setOpenMenu(null); setCoverGallery(g); }}>
                        <GmIcon name="image" /> Change cover
                      </button>
                      <button onClick={() => { setOpenMenu(null); void resetStats(g); }}>
                        <GmIcon name="eye" /> Reset stats
                      </button>
                      <button
                        className="is-danger"
                        onClick={() => {
                          setOpenMenu(null);
                          void deleteFromDashboard(g);
                        }}
                      >
                        <GmIcon name="trash" /> Move to trash
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>
      {notice && <aside className="gm-dashboard-notice">{notice}</aside>}
      {quickPreview?.previewToken && (
        <div className="preview-modal" role="dialog" aria-modal="true">
          <div className="preview-toolbar">
            <strong>{galleryName(quickPreview)}</strong>
            <div>
              <button className={quickPreviewMode === "computer" ? "active" : ""} onClick={() => setQuickPreviewMode("computer")}>Computer</button>
              <button className={quickPreviewMode === "phone" ? "active" : ""} onClick={() => setQuickPreviewMode("phone")}>Phone</button>
              <button onClick={() => setQuickPreview(null)}>Close</button>
            </div>
          </div>
          <div className={`preview-device is-${quickPreviewMode}`}>
            <iframe title="Client gallery preview" src={`${window.location.origin}${BASE}/couple/?id=${encodeURIComponent(quickPreview.slug)}&preview=${encodeURIComponent(quickPreview.previewToken)}${brandQuery(quickPreview)}`} />
          </div>
        </div>
      )}
      {coverGallery && (
        <div className="cover-modal" role="dialog" aria-modal="true">
          <section>
            <div className="cover-modal-head">
              <div><small>Quick edit</small><h2>Change cover</h2></div>
              <button aria-label="Close" onClick={() => setCoverGallery(null)}><GmIcon name="close" /></button>
            </div>
            <div className="cover-targets">
              <button className={quickCoverField === "computerCoverUrl" ? "active" : ""} onClick={() => setQuickCoverField("computerCoverUrl")}>Computer Cover</button>
              <button className={quickCoverField === "phoneCoverUrl" ? "active" : ""} onClick={() => setQuickCoverField("phoneCoverUrl")}>Phone Cover</button>
            </div>
            <label className="cover-upload">
              <GmIcon name="upload" /> {coverUploading ? "Uploading…" : "Upload new cover"}
              <input hidden type="file" accept="image/*" disabled={coverUploading} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void uploadQuickCover(file);
              }} />
            </label>
            <p>Or choose from media already in this gallery.</p>
            <div className="cover-library">
              {coverGallery.media.flatMap((item) => {
                const url = item.type === "photo" ? item.url : item.posterUrl;
                return url ? [<button key={item.id} onClick={() => void applyQuickCover(url)}><img src={url} alt={item.alt || item.title || item.filename} /></button>] : [];
              })}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

function Editor({
  gallery,
  change,
  close,
  save,
  busy,
  notice,
  code,
}: {
  gallery: Gallery;
  change: (g: Gallery) => void;
  close: () => void;
  save: (g: Gallery, p: boolean) => void;
  busy: boolean;
  notice: string;
  code: string;
}) {
  const [uploading, setUploading] = useState<string | null>(null),
    [progress, setProgress] = useState(0),
    [uploadStage, setUploadStage] = useState<"uploading" | "processing">(
      "uploading",
    ),
    [processingStartedAt, setProcessingStartedAt] = useState<number | null>(
      null,
    ),
    [elapsedSeconds, setElapsedSeconds] = useState(0),
    [videoStates, setVideoStates] = useState<Record<string, string>>({}),
    [dropActive, setDropActive] = useState(false),
    [rawDropActive, setRawDropActive] = useState(false),
    [draggedMediaIds, setDraggedMediaIds] = useState<string[]>([]),
    [dropTargetId, setDropTargetId] = useState<string | null>(null),
    [picked, setPicked] = useState<string[]>([]),
    [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null),
    [coverFor, setCoverFor] = useState<string | null>(null),
    [coverUploading, setCoverUploading] = useState(false),
    [coverSource, setCoverSource] = useState<"frames" | "photos">("frames"),
    [folderView, setFolderView] = useState("all"),
    [renamingFolder, setRenamingFolder] = useState<string | null>(null),
    [folderDropId, setFolderDropId] = useState<string | null>(null),
    [coverDraft, setCoverDraft] = useState<{ url: string; position: string; zoom: number } | null>(null),
    [galleryFraming, setGalleryFraming] = useState<{ field: "computerCoverUrl" | "phoneCoverUrl"; url: string; saveUrl?: string; position: string; zoom: number } | null>(null),
    [galleryCoverFor, setGalleryCoverFor] = useState<
      "computerCoverUrl" | "phoneCoverUrl" | null
    >(null),
    [deleting, setDeleting] = useState(false),
    [previewMode, setPreviewMode] = useState<"computer" | "phone" | null>(null),
    [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle"),
    [healthState, setHealthState] = useState<{ ok: boolean; issues: string[] } | null>(null),
    [checkingHealth, setCheckingHealth] = useState(false),
    [queue, setQueue] = useState<QueueItem[]>([]);
  const queueFiles = useRef<Map<string, File>>(new Map());
  const lastPicked = useRef<string | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicked([]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const currentQueueId = useRef<string | null>(null);
  useEffect(() => {
    const id = currentQueueId.current;
    if (id) patchQueue(id, { progress });
  }, [progress]);
  const patchQueue = (id: string, patch: Partial<QueueItem>) =>
    setQueue((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const galleryRef = useRef(gallery);
  const lastAutosaved = useRef(JSON.stringify(gallery)),
    // The first save fixes the gallery's link, so wait until the name fields are left.
    [editingName, setEditingName] = useState(false),
    [linkDraft, setLinkDraft] = useState<string | null>(null),
    [linkState, setLinkState] = useState<{ busy?: boolean; note?: string }>({});
  const automaticPublishStarted = useRef(false);
  useEffect(() => {
    galleryRef.current = gallery;
  }, [gallery]);
  useEffect(() => {
    if (!processingStartedAt) {
      setElapsedSeconds(0);
      return;
    }
    const update = () =>
      setElapsedSeconds(Math.floor((Date.now() - processingStartedAt) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [processingStartedAt]);
  const pendingVideoIds = gallery.media
    .filter((item) => item.type === "video" && item.assetId && !item.playbackId)
    .map((item) => item.assetId)
    .join(",");
  const films = gallery.media.filter((item) => item.type === "video");
  const readyFilms = films.filter((item) => Boolean(item.playbackId)).length;
  const pendingFilms = films.filter((item) => item.assetId && !item.playbackId).length;
  const publishingFilms = Boolean(gallery.publishPending && pendingFilms > 0);
  const [publishStartedAt, setPublishStartedAt] = useState<number | null>(
    publishingFilms ? Date.now() : null,
  );
  const [publishElapsed, setPublishElapsed] = useState(0);
  useEffect(() => {
    if (!publishingFilms) return;
    if (!publishStartedAt) setPublishStartedAt(Date.now());
    const update = () =>
      setPublishElapsed(Math.floor((Date.now() - (publishStartedAt || Date.now())) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [publishingFilms, publishStartedAt]);
  useEffect(() => {
    if (!gallery.slug || !pendingVideoIds) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      const current = galleryRef.current;
      const pending = current.media.filter(
        (item) => item.type === "video" && item.assetId && !item.playbackId,
      );
      if (!pending.length) return;
      try {
        const results = await Promise.all(
          pending.map(async (item) => {
            const response = await fetch(`${API}/api/videos/${item.assetId}`, {
              headers: { Authorization: `Bearer ${code}` },
            });
            if (!response.ok) throw new Error("Could not check film status");
            return { item, state: await response.json() };
          }),
        );
        if (stopped) return;
        setVideoStates((previous) => ({
          ...previous,
          ...Object.fromEntries(
            results.map(({ item, state }) => [
              item.id,
              state.progressState || state.status,
            ]),
          ),
        }));
        const ready = new Map(
          results
            .filter(({ state }) => state.playbackId)
            .map(({ item, state }) => [item.id, state.playbackId]),
        );
        if (ready.size) {
          const latest = galleryRef.current;
          const updated = {
            ...latest,
            media: latest.media.map((item) =>
              ready.has(item.id)
                ? { ...item, playbackId: ready.get(item.id) }
                : item,
            ),
          };
          galleryRef.current = updated;
          change(updated);
          await persist(updated);
        }
        if (results.some(({ state }) => !state.playbackId))
          timer = window.setTimeout(poll, 5000);
      } catch {
        if (!stopped) timer = window.setTimeout(poll, 10000);
      }
    };
    poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [pendingVideoIds, gallery.slug, code]);
  useEffect(() => {
    if (
      gallery.publishPending &&
      films.length > 0 &&
      pendingFilms === 0 &&
      films.every((item) => item.playbackId) &&
      !automaticPublishStarted.current
    ) {
      automaticPublishStarted.current = true;
      void save({ ...galleryRef.current, publishPending: false }, true);
    }
  }, [gallery.publishPending, pendingFilms, readyFilms]);
  const set = (k: keyof Gallery, v: any) => change({ ...gallery, [k]: v });
  const business = isBusiness(gallery);
  const folders = gallery.folders || [],
    folderMode = folders.length > 0,
    folderIdSet = new Set(folders.map((folder) => folder.id)),
    isUnsorted = (item: Media) => folderMode && !folderIdSet.has(item.folderId || ""),
    unsorted = gallery.media.filter(isUnsorted),
    openFolder = folders.find((folder) => folder.id === folderView),
    shownView = !folderMode ? "all" : openFolder ? openFolder.id : folderView === "unsorted" && unsorted.length ? "unsorted" : "all",
    // The grids below show the open folder only.
    inView = (item: Media) =>
      shownView === "all" || (shownView === "unsorted" ? isUnsorted(item) : item.folderId === shownView),
    folderOf = (item: Media) => folders.find((folder) => folder.id === item.folderId);
  const rawMedia = gallery.media.filter((item) => item.raw && inView(item));
  const photoIds = gallery.media.filter((item) => item.type === "photo" && !item.raw && inView(item)).map((item) => item.id),
    rawIds = rawMedia.map((item) => item.id);
  const commit = (updated: Gallery) => {
    galleryRef.current = updated;
    change(updated);
  };
  const setFolders = (next: Folder[], media = galleryRef.current.media) =>
    commit({ ...galleryRef.current, folders: next, media });
  const newFolderId = () => crypto.randomUUID().slice(0, 8);
  function startFolders() {
    const first = { id: newFolderId(), name: "DAY 1" },
      second = { id: newFolderId(), name: "DAY 2" };
    // Everything already uploaded starts in the first folder, so nothing is left out.
    setFolders([first, second], galleryRef.current.media.map((item) => ({ ...item, folderId: first.id })));
    setFolderView(first.id);
    setRenamingFolder(first.id);
  }
  function addFolder() {
    const folder = { id: newFolderId(), name: `DAY ${folders.length + 1}` };
    setFolders([...folders, folder]);
    setFolderView(folder.id);
    setRenamingFolder(folder.id);
  }
  function renameFolder(id: string, name: string) {
    setFolders(folders.map((folder) => (folder.id === id ? { ...folder, name } : folder)));
  }
  function moveFolder(id: string, step: -1 | 1) {
    const from = folders.findIndex((folder) => folder.id === id),
      to = from + step;
    if (from < 0 || to < 0 || to >= folders.length) return;
    const next = [...folders];
    [next[from], next[to]] = [next[to], next[from]];
    setFolders(next);
  }
  function deleteFolder(id: string) {
    const folder = folders.find((item) => item.id === id);
    if (!folder) return;
    const files = gallery.media.filter((item) => item.folderId === id).length;
    if (folders.length <= 2) {
      if (!window.confirm(`Remove folders from this gallery?\n\nA gallery needs at least two folders, so deleting “${folder.name}” turns folders off. Every file stays in the gallery, as one list like before.`)) return;
      setFolders([], galleryRef.current.media.map(({ folderId: _folder, ...item }) => item));
      setFolderView("all");
      return;
    }
    const target = folders.find((item) => item.id !== id)!;
    if (!window.confirm(`Delete the folder “${folder.name}”?${files ? `\n\nIts ${files} ${files === 1 ? "file moves" : "files move"} to “${target.name}”. No files are deleted.` : ""}`)) return;
    setFolders(
      folders.filter((item) => item.id !== id),
      galleryRef.current.media.map((item) => (item.folderId === id ? { ...item, folderId: target.id } : item)),
    );
    setFolderView(target.id);
  }
  function moveToFolder(ids: string[], folderId: string) {
    if (!ids.length || !folderIdSet.has(folderId)) return;
    void updateMedia(galleryRef.current.media.map((item) => (ids.includes(item.id) ? { ...item, folderId } : item)));
    setPicked((current) => current.filter((id) => !ids.includes(id)));
  }
  const folderCounts = (folder: Folder) => {
    const items = gallery.media.filter((item) => item.folderId === folder.id);
    return {
      total: items.length,
      photos: items.filter((item) => item.type === "photo").length,
      films: items.filter((item) => item.type === "video").length,
    };
  };
  const folderChips = (
    <div className="gm-folder-chips" role="tablist" aria-label="Folders">
      <button role="tab" aria-selected={shownView === "all"} className={shownView === "all" ? "active" : ""} onClick={() => setFolderView("all")}>
        All <b>{gallery.media.length}</b>
      </button>
      {folders.map((folder) =>
        renamingFolder === folder.id ? (
          <input
            key={folder.id}
            className="gm-folder-rename"
            aria-label="Folder name"
            autoFocus
            value={folder.name}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => renameFolder(folder.id, event.target.value)}
            onBlur={() => setRenamingFolder(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") setRenamingFolder(null);
            }}
          />
        ) : (
          <button
            key={folder.id}
            role="tab"
            aria-selected={shownView === folder.id}
            className={[shownView === folder.id && "active", folderDropId === folder.id && "is-drop-target", !folder.name.trim() && "is-unnamed"].filter(Boolean).join(" ")}
            title="Double-click to rename · Drop files here to move them"
            onClick={() => setFolderView(folder.id)}
            onDoubleClick={() => setRenamingFolder(folder.id)}
            onDragOver={(event) => {
              if (!draggedMediaIds.length) return;
              event.preventDefault();
              setFolderDropId(folder.id);
            }}
            onDragLeave={() => setFolderDropId(null)}
            onDrop={(event) => {
              event.preventDefault();
              moveToFolder(draggedMediaIds, folder.id);
              setDraggedMediaIds([]);
              setDropTargetId(null);
              setFolderDropId(null);
            }}
          >
            <GmIcon name="folder" /> {folder.name || "Untitled"} <b>{folderCounts(folder).total}</b>
          </button>
        ),
      )}
      {unsorted.length > 0 && (
        <button role="tab" aria-selected={shownView === "unsorted"} className={`is-unsorted ${shownView === "unsorted" ? "active" : ""}`} onClick={() => setFolderView("unsorted")}>
          Not in a folder <b>{unsorted.length}</b>
        </button>
      )}
      <button className="gm-folder-add" onClick={addFolder}><GmIcon name="plus" /> Add folder</button>
    </div>
  );
  const folderAlert = unsorted.length > 0 && (
    <div className="gm-folder-alert" role="alert">
      <strong>{unsorted.length} {unsorted.length === 1 ? "file is" : "files are"} not in a folder</strong>
      <span>Every file must be in a folder before you publish. Select them and use “Move to folder”, or drag them onto a folder.</span>
      {shownView !== "unsorted" && <button onClick={() => setFolderView("unsorted")}>Show them</button>}
    </div>
  );
  const folderPanel = (
    <section className={`gm-folders ${folderMode ? "is-on" : ""}`}>
      {!folderMode ? (
        <div className="gm-folders-off">
          <div>
            <strong><GmIcon name="folder" /> Folders</strong>
            <span>Optional · Split the gallery into folders such as DAY 1, DAY 2, DAY 3. Your client opens a folder, then sees its photos and films.</span>
          </div>
          <button className="gm-ghost" onClick={startFolders}><GmIcon name="plus" /> Split into folders</button>
        </div>
      ) : (
        <>
          <div className="gm-folders-head">
            <small>Folders</small>
            {openFolder && (
              <div className="gm-folder-tools">
                <button onClick={() => setRenamingFolder(openFolder.id)}>Rename</button>
                <button disabled={folders[0]?.id === openFolder.id} onClick={() => moveFolder(openFolder.id, -1)} aria-label="Move folder left">←</button>
                <button disabled={folders[folders.length - 1]?.id === openFolder.id} onClick={() => moveFolder(openFolder.id, 1)} aria-label="Move folder right">→</button>
                <button className="is-danger" onClick={() => deleteFolder(openFolder.id)}>Delete folder</button>
              </div>
            )}
          </div>
          {folderChips}
          {folderAlert}
          {openFolder && (() => {
            const counts = folderCounts(openFolder),
              folderFilms = gallery.media.filter((item) => item.folderId === openFolder.id && item.type === "video" && !item.raw),
              background = folderFilms.find((item) => item.id === openFolder.featuredVideoId) || folderFilms[0],
              automatic = background?.posterUrl || (background?.playbackId ? `https://image.mux.com/${background.playbackId}/thumbnail.webp?time=0&width=480&fit_mode=smartcrop` : undefined) ||
                gallery.media.find((item) => item.folderId === openFolder.id && item.type === "photo")?.url;
            return (
              <div className="gm-folder-card">
                <div className="gm-folder-card-preview">
                  {(openFolder.coverUrl || automatic) && (
                    <img src={openFolder.coverUrl || automatic} alt="" style={openFolder.coverUrl ? framed(openFolder.coverPosition, openFolder.coverZoom) : undefined} />
                  )}
                  <span>{openFolder.name || "Untitled"}</span>
                </div>
                <div className="gm-folder-card-copy">
                  <small>Folder card · what your client clicks</small>
                  <strong>{counts.photos} {counts.photos === 1 ? "photo" : "photos"} · {counts.films} {counts.films === 1 ? "film" : "films"}</strong>
                  <span>{background ? <>Background film: {background.title || background.filename}</> : "Add a film to give this folder a background film"}</span>
                  <div>
                    <button onClick={() => { setCoverDraft(null); setCoverFor(`folder:${openFolder.id}`); }}>
                      {openFolder.coverUrl ? "Change cover" : "Choose cover"}
                    </button>
                    {openFolder.coverUrl && (
                      <button onClick={() => { setCoverDraft({ url: openFolder.coverUrl!, position: openFolder.coverPosition || "50% 50%", zoom: openFolder.coverZoom || 1 }); setCoverFor(`folder:${openFolder.id}`); }}>
                        Adjust position
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </>
      )}
    </section>
  );
  const pickedBar = (scope: string[]) => {
    const count = picked.filter((id) => scope.includes(id)).length;
    return count ? (
      <div className="gm-picked-bar">
        <strong>{count} selected</strong>
        <span>Drag any of them to move the group</span>
        <button onClick={() => movePickedToEdge("start", scope)}>Move to start</button>
        <button onClick={() => movePickedToEdge("end", scope)}>Move to end</button>
        {folderMode && (
          <select
            className="gm-move-folder"
            value=""
            aria-label="Move to folder"
            onChange={(event) => moveToFolder(picked.filter((id) => scope.includes(id)), event.target.value)}
          >
            <option value="">Move to folder…</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>{folder.name || "Untitled"}</option>
            ))}
          </select>
        )}
        <button onClick={() => setPicked([])}>Clear</button>
      </div>
    ) : null;
  };
  const sortable = (id: string, scope: string[]) => ({
    "data-media-id": id,
    draggable: true,
    onClick: (event: ReactMouseEvent) => pickMedia(event, id, scope),
    onDragStart: (event: ReactDragEvent) => startMediaDrag(event, id),
    onDragOver: (event: ReactDragEvent) => {
      event.preventDefault();
      if (dropTargetId !== id) setDropTargetId(id);
    },
    onDragEnd: () => {
      setDraggedMediaIds([]);
      setDropTargetId(null);
    },
    onDrop: () => moveMedia(id),
  });
  const sortClass = (id: string, extra = "") =>
    [extra, picked.includes(id) && "is-picked", draggedMediaIds.includes(id) && "is-dragging", dropTargetId === id && !draggedMediaIds.includes(id) && "is-drop-target"]
      .filter(Boolean)
      .join(" ");
  async function persist(value: Gallery) {
    const response = await fetch(`${API}/api/galleries/${value.slug}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${code}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(value),
    });
    if (!response.ok) throw new Error("Could not save gallery progress");
  }
  // Older uploads have no stored checksum; the ZIP download needs one per file.
  const missingChecksums = gallery.media.filter((item) => typeof item.crc32 !== "number" && item.originalKey).map((item) => item.id).join(",");
  const [checksumProgress, setChecksumProgress] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    if (!missingChecksums || !gallery.slug || uploading) return;
    let stopped = false;
    (async () => {
      const ids = missingChecksums.split(",");
      setChecksumProgress({ done: 0, total: ids.length });
      for (const [index, id] of ids.entries()) {
        if (stopped) return;
        const item = galleryRef.current.media.find((media) => media.id === id);
        if (!item) continue;
        try {
          const response = await fetch(`${API}/api/download?key=${encodeURIComponent(item.originalKey)}&name=checksum`);
          if (!response.ok || !response.body) continue;
          const hash = await createCRC32();
          hash.init();
          let size = 0;
          const reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            hash.update(value);
          }
          if (stopped) return;
          const crc32 = parseInt(hash.digest("hex"), 16);
          const updated = {
            ...galleryRef.current,
            media: galleryRef.current.media.map((media) => (media.id === id ? { ...media, crc32, size } : media)),
          };
          galleryRef.current = updated;
          change(updated);
          await persist(updated);
        } catch {
          // Leave it for the next visit; the Worker can still compute it.
        }
        setChecksumProgress({ done: index + 1, total: ids.length });
      }
      setChecksumProgress(null);
    })();
    return () => {
      stopped = true;
    };
  }, [missingChecksums, gallery.slug, uploading]);
  useEffect(() => {
    const slug = gallerySlug(gallery);
    if (!slug || !hasName(gallery) || (!gallery.slug && editingName)) return;
    const candidate = { ...gallery, slug };
    const serialized = JSON.stringify(candidate);
    if (serialized === lastAutosaved.current) return;
    setSaveState("saving");
    const timer = window.setTimeout(async () => {
      try {
        await persist(candidate);
        lastAutosaved.current = serialized;
        galleryRef.current = candidate;
        if (!gallery.slug) change(candidate);
        setSaveState("saved");
      } catch {
        setSaveState("error");
      }
    }, 850);
    return () => window.clearTimeout(timer);
  }, [gallery, editingName]);
  // The gallery's public link. Changing it on a saved gallery breaks the old link.
  const currentLink = gallerySlug(gallery),
    nextLink = (linkDraft ?? currentLink).replace(/^-+|-+$/g, ""),
    linkChanged = linkDraft !== null && Boolean(nextLink) && nextLink !== currentLink;
  async function changeLink() {
    if (!linkChanged || linkState.busy) return;
    const auth = { Authorization: `Bearer ${code}`, "Content-Type": "application/json" };
    setLinkState({ busy: true });
    try {
      if (!gallery.slug) {
        const taken = await fetch(`${API}/api/galleries/${nextLink}`, { headers: auth });
        if (taken.ok) return setLinkState({ note: "This link is already used by another gallery" });
        change({ ...gallery, slug: nextLink });
      } else {
        if (!window.confirm(`The old link ${SITE.replace("https://", "")}/${gallery.slug} will stop working. Change it?`))
          return setLinkState({});
        const response = await fetch(`${API}/api/galleries/${gallery.slug}/rename`, {
          method: "POST",
          headers: auth,
          body: JSON.stringify({ slug: nextLink }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) return setLinkState({ note: result.error || "Could not change the link" });
        lastAutosaved.current = JSON.stringify(result);
        galleryRef.current = result;
        change(result);
      }
      setLinkDraft(null);
      setLinkState({ note: "Link updated" });
    } catch {
      setLinkState({ note: "Could not change the link" });
    }
  }
  async function openPreview() {
    const slug = gallerySlug(gallery);
    if (!slug) return alert(isBusiness(gallery) ? "Add the gallery name first" : "Add both names first");
    const updated = {
      ...galleryRef.current,
      slug,
      published: galleryRef.current.published,
      previewToken: galleryRef.current.previewToken || crypto.randomUUID(),
    };
    await persist(updated);
    galleryRef.current = updated;
    change(updated);
    setPreviewMode("computer");
  }
  async function runHealthCheck() {
    const slug = gallerySlug(gallery);
    if (!slug) return alert(isBusiness(gallery) ? "Add the gallery name first" : "Add both names first");
    setCheckingHealth(true);
    try {
      await persist({ ...galleryRef.current, slug, published: false });
      const response = await fetch(`${API}/api/galleries/${slug}/health`, {
        headers: { Authorization: `Bearer ${code}` },
      });
      const result = await response.json();
      setHealthState({ ok: Boolean(result.ok), issues: result.issues || [] });
    } catch (error) {
      setHealthState({ ok: false, issues: [(error as Error).message] });
    } finally {
      setCheckingHealth(false);
    }
  }
  async function updateMedia(media: Media[]) {
    const updated = { ...galleryRef.current, media };
    galleryRef.current = updated;
    change(updated);
    if (updated.slug) {
      try {
        await persist(updated);
      } catch (error) {
        alert((error as Error).message);
      }
    }
  }
  // Moves every dragged item (keeping their relative order) to the target's spot.
  function moveMedia(targetId: string) {
    const ids = draggedMediaIds;
    setDraggedMediaIds([]);
    setDropTargetId(null);
    if (!ids.length || ids.includes(targetId)) return;
    const media = galleryRef.current.media,
      from = media.findIndex((item) => ids.includes(item.id)),
      to = media.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const moving = media.filter((item) => ids.includes(item.id)),
      rest = media.filter((item) => !ids.includes(item.id));
    rest.splice(rest.findIndex((item) => item.id === targetId) + (to > from ? 1 : 0), 0, ...moving);
    void updateMedia(rest);
  }
  function movePickedToEdge(edge: "start" | "end", scope: string[]) {
    const ids = picked.filter((id) => scope.includes(id)),
      anchor = (edge === "start" ? scope : [...scope].reverse()).find((id) => !ids.includes(id));
    if (!ids.length || !anchor) return;
    const media = galleryRef.current.media,
      moving = media.filter((item) => ids.includes(item.id)),
      rest = media.filter((item) => !ids.includes(item.id));
    rest.splice(rest.findIndex((item) => item.id === anchor) + (edge === "end" ? 1 : 0), 0, ...moving);
    void updateMedia(rest);
  }
  // Finder-style picking: click selects one, ⌘/Ctrl toggles, Shift adds a range.
  function pickMedia(event: ReactMouseEvent, id: string, scope: string[]) {
    if ((event.target as HTMLElement).closest("button")) return;
    if (event.metaKey || event.ctrlKey)
      setPicked((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    else if (event.shiftKey && lastPicked.current && scope.includes(lastPicked.current)) {
      const [a, b] = [scope.indexOf(lastPicked.current), scope.indexOf(id)].sort((x, y) => x - y);
      setPicked((current) => [...new Set([...current, ...scope.slice(a, b + 1)])]);
    } else setPicked((current) => current.length === 1 && current[0] === id ? [] : [id]);
    lastPicked.current = id;
  }
  function startMediaDrag(event: ReactDragEvent, id: string) {
    const ids = picked.includes(id) ? picked : [id];
    if (!picked.includes(id)) setPicked([]);
    setDraggedMediaIds(ids);
    if (ids.length > 1) {
      const ghost = document.createElement("div");
      ghost.className = "gm-drag-ghost";
      ghost.textContent = `${ids.length} items`;
      document.body.appendChild(ghost);
      event.dataTransfer.setDragImage(ghost, 24, 20);
      window.setTimeout(() => ghost.remove(), 0);
    }
  }
  // Rubber-band selection: drag on empty space around the thumbnails.
  function startMarquee(event: ReactMouseEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("figure, button, input, textarea, select, label, a, .film"))
      return;
    event.preventDefault();
    const area = event.currentTarget,
      x = event.clientX,
      y = event.clientY,
      base = event.metaKey || event.ctrlKey || event.shiftKey ? picked : [];
    let moved = false;
    const onMove = (move: MouseEvent) => {
      const left = Math.min(x, move.clientX), top = Math.min(y, move.clientY),
        right = Math.max(x, move.clientX), bottom = Math.max(y, move.clientY);
      if (!moved && right - left < 4 && bottom - top < 4) return;
      moved = true;
      setMarquee({ left, top, width: right - left, height: bottom - top });
      const hits = [...area.querySelectorAll<HTMLElement>("figure[data-media-id]")]
        .filter((figure) => {
          const box = figure.getBoundingClientRect();
          return box.left < right && box.right > left && box.top < bottom && box.bottom > top;
        })
        .map((figure) => figure.dataset.mediaId!);
      setPicked([...new Set([...base, ...hits])]);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setMarquee(null);
      if (!moved) setPicked(base);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }
  async function uploadCoverPhoto(file: File | undefined, use: (url: string) => void) {
    if (!file || !file.type.startsWith("image/") || coverUploading) return;
    if (!gallery.slug) return alert("Add the names first, then upload a cover.");
    setCoverUploading(true);
    try {
      const web = await resize(file),
        key = await signed(web, `${file.name}.cover.jpg`, "photo-web", gallery.slug, await fingerprint(web));
      use(`${API}/media/${key}`);
    } catch {
      alert("Cover upload failed. Please try again.");
    } finally {
      setCoverUploading(false);
    }
  }
  function selectVideoCover(videoId: string, posterUrl?: string, posterPosition?: string, posterZoom?: number) {
    if (videoId.startsWith("folder:")) {
      const id = videoId.slice("folder:".length),
        updated = {
          ...galleryRef.current,
          folders: (galleryRef.current.folders || []).map((folder) =>
            folder.id === id
              ? { ...folder, coverUrl: posterUrl, coverPosition: posterUrl ? posterPosition : undefined, coverZoom: posterUrl && posterZoom && posterZoom > 1 ? posterZoom : undefined }
              : folder,
          ),
        };
      setCoverFor(null);
      setCoverDraft(null);
      commit(updated);
      return;
    }
    const media = galleryRef.current.media.map((item) =>
      item.id === videoId ? { ...item, posterUrl, posterPosition, posterZoom: posterZoom && posterZoom > 1 ? posterZoom : undefined } : item,
    );
    setCoverFor(null);
    setCoverDraft(null);
    void updateMedia(media);
  }
  function selectGalleryCover(
    field: "computerCoverUrl" | "phoneCoverUrl",
    coverUrl?: string,
    position?: string,
    zoom?: number,
  ) {
    const phone = field === "phoneCoverUrl";
    const updated = {
      ...galleryRef.current,
      [field]: coverUrl,
      [phone ? "phoneCoverPosition" : "computerCoverPosition"]: position,
      [phone ? "phoneCoverZoom" : "computerCoverZoom"]: zoom && zoom > 1 ? zoom : undefined,
    };
    setGalleryFraming(null);
    galleryRef.current = updated;
    change(updated);
    setGalleryCoverFor(null);
    if (updated.slug) void persist(updated);
  }
  const coverCandidates = gallery.media.flatMap((item) => {
    const url = item.type === "photo" ? item.url : item.posterUrl;
    return url
      ? [{ id: item.id, url, alt: item.alt || item.title || item.filename }]
      : [];
  });
  const automaticCover = coverCandidates[0]?.url;
  // Link previews (WhatsApp etc.) get a landscape crop of the cover. Same
  // cover choice as the media API's galleryCover().
  const { cover: shareCover, position: sharePosition, zoom: shareZoom, key: shareKey } = shareSpec(gallery);
  useEffect(() => {
    if (!gallery.slug || !shareCover || gallery.shareImageFor === shareKey || uploading) return;
    const timer = window.setTimeout(async () => {
      try {
        const image = await renderShareImage(shareCover, sharePosition, shareZoom),
          key = await signed(image, "share-preview.jpg", "photo-web", gallery.slug, await fingerprint(image));
        const updated = { ...galleryRef.current, shareImageUrl: `${API}/media/${key}`, shareImageFor: shareKey };
        galleryRef.current = updated;
        change(updated);
        await persist(updated);
      } catch {
        // The preview then falls back to the plain cover; nothing else depends on it.
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [shareKey, gallery.slug, gallery.shareImageFor, uploading]);
  async function deleteGallery() {
    if (!gallery.slug) return;
    const names = galleryName(gallery) || gallery.slug;
    if (
      !window.confirm(
        `Move ${names}'s gallery to Trash?\n\nYou can restore it for 30 days before the files are permanently removed.`,
      )
    )
      return;
    setDeleting(true);
    try {
      const response = await fetch(`${API}/api/galleries/${gallery.slug}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${code}` },
        }),
        data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Could not delete gallery");
      close();
    } catch (error) {
      alert((error as Error).message);
      setDeleting(false);
    }
  }
  async function signed(
    file: Blob,
    filename: string,
    kind: string,
    slug: string,
    sha256: string,
  ) {
    if (file.size >= 48 * 1024 * 1024) {
      const sessionKey = `rz-gallery-upload-${sha256}`;
      type UploadSession = {
        key: string;
        uploadId: string;
        parts: { partNumber: number; etag: string }[];
      };
      let session: UploadSession | null = null;
      try {
        session = JSON.parse(localStorage.getItem(sessionKey) || "null");
      } catch {
        localStorage.removeItem(sessionKey);
      }
      if (!session) {
        const started = await fetch(`${API}/api/multipart/start`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${code}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            coupleSlug: slug,
            contentType: file.type || "application/octet-stream",
            kind,
            sha256,
          }),
        });
        const data = await started.json();
        if (!started.ok) throw new Error(data.error || "Could not prepare upload");
        if (data.exists) return data.key as string;
        session = { key: data.key, uploadId: data.uploadId, parts: [] };
        localStorage.setItem(sessionKey, JSON.stringify(session));
      }
      const chunkSize = 8 * 1024 * 1024;
      const totalParts = Math.ceil(file.size / chunkSize);
      for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
        if (session.parts.some((part) => part.partNumber === partNumber)) continue;
        const chunk = file.slice((partNumber - 1) * chunkSize, Math.min(partNumber * chunkSize, file.size));
        let uploaded: { partNumber: number; etag: string } | null = null;
        for (let attempt = 1; attempt <= 3 && !uploaded; attempt++) {
          const response = await fetch(
            `${API}/api/multipart/part?key=${encodeURIComponent(session.key)}&uploadId=${encodeURIComponent(session.uploadId)}&partNumber=${partNumber}`,
            { method: "PUT", headers: { Authorization: `Bearer ${code}` }, body: chunk },
          );
          if (response.ok) uploaded = await response.json();
          else if (attempt === 3) throw new Error(`Upload failed on part ${partNumber}`);
          else await new Promise((resolve) => window.setTimeout(resolve, attempt * 1200));
        }
        session.parts.push(uploaded!);
        localStorage.setItem(sessionKey, JSON.stringify(session));
        setProgress(Math.round((session.parts.length / totalParts) * 100));
      }
      const completed = await fetch(`${API}/api/multipart/complete`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${code}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(session),
      });
      if (!completed.ok) throw new Error("Could not finalize upload");
      localStorage.removeItem(sessionKey);
      return session.key;
    }
    const response = await fetch(`${API}/api/uploads`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${code}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        coupleSlug: slug,
        filename,
        contentType: file.type || "application/octet-stream",
        kind,
        sha256,
      }),
    });
    if (!response.ok) throw new Error("Could not prepare upload");
    const data = await response.json();
    if (data.exists) return data.key as string;
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("PUT", data.uploadUrl);
          xhr.setRequestHeader("Content-Type", data.contentType);
          xhr.upload.onprogress = (e) =>
            e.lengthComputable &&
            setProgress(Math.round((e.loaded / e.total) * 100));
          xhr.onload = () =>
            xhr.status < 300
              ? resolve()
              : reject(new Error(`Upload failed (storage returned ${xhr.status})`));
          xhr.onerror = () => reject(new Error("Upload lost its connection"));
          xhr.send(file);
        });
        lastError = null;
        break;
      } catch (error) {
        lastError = error as Error;
        if (attempt < 3) await new Promise((resolve) => window.setTimeout(resolve, attempt * 1200));
      }
    }
    if (lastError) throw new Error(`${lastError.message}. Retried 3 times.`);
    return data.key;
  }
  async function fingerprint(file: Blob) {
    const hash = await createSHA256();
    hash.init();
    const chunkSize = 8 * 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer();
      hash.update(new Uint8Array(chunk));
    }
    return hash.digest("hex");
  }
  async function checksum(file: Blob) {
    const hash = await createCRC32();
    hash.init();
    const chunkSize = 8 * 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      hash.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()));
    }
    return parseInt(hash.digest("hex"), 16);
  }
  async function addFiles(files: File[], retryIds?: string[], raw: boolean | boolean[] = false) {
    if (uploading || !files.length) return;
    const slug = gallerySlug(gallery);
    if (!slug) return alert(isBusiness(gallery) ? "Add the gallery name first" : "Add both names first");
    if (folderMode && !openFolder) return alert("Open a folder first. New files go into the folder that is open.");
    const folderFlag = openFolder ? { folderId: openFolder.id } : {};
    const isRaw = (index: number) => (Array.isArray(raw) ? Boolean(raw[index]) : raw);
    const accepted = files
      .map((file, index) => ({ file, raw: isRaw(index), retryId: retryIds?.[index] }))
      .filter(({ file }) => file.type.startsWith("image/") || file.type.startsWith("video/"));
    const supported = accepted.map(({ file }) => file);
    const items: QueueItem[] = accepted.map(({ file, raw, retryId }) => ({
      id: retryId || crypto.randomUUID(),
      name: file.name,
      size: file.size,
      kind: file.type.startsWith("image/") ? "photo" : "film",
      status: "queued",
      progress: 0,
      ...(raw ? { raw: true } : {}),
    }));
    items.forEach((item, index) => queueFiles.current.set(item.id, supported[index]));
    setQueue((current) => {
      const kept = current.filter((item) => item.status !== "done" && item.status !== "skipped" && !retryIds?.includes(item.id));
      return [...kept, ...items];
    });
    for (const [index, file] of supported.entries()) {
      const queueId = items[index].id;
      const rawFile = Boolean(items[index].raw);
      const rawFlag = rawFile ? { raw: true as const } : {};
      currentQueueId.current = queueId;
      patchQueue(queueId, { status: "uploading", progress: 0, error: undefined });
      setUploading(file.name);
      setProgress(0);
      setUploadStage("uploading");
      setProcessingStartedAt(null);
      try {
        const [sha256, crc32] = await Promise.all([fingerprint(file), checksum(file)]);
        if (
          galleryRef.current.media.some(
            (item) =>
              item.type === (file.type.startsWith("image/") ? "photo" : "video") &&
              item.sha256 === sha256 &&
              Boolean(item.raw) === rawFile,
          )
        ) {
          patchQueue(queueId, { status: "skipped", progress: 100 });
          continue;
        }
        if (file.type.startsWith("image/")) {
          const originalKey = await signed(file, file.name, "photo", slug, sha256),
            web = await resize(file),
            ratio = await imageRatio(web),
            webSha256 = await fingerprint(web),
            webKey = await signed(
              web,
              `${file.name}.web.jpg`,
              "photo-web",
              slug,
              webSha256,
            );
          const media = [
            ...galleryRef.current.media,
            {
              id: crypto.randomUUID(),
              type: "photo" as const,
              title: "",
              alt: file.name,
              filename: file.name,
              sha256,
              crc32,
              size: file.size,
              originalKey,
              url: `${API}/media/${webKey}`,
              ...(ratio ? { ratio } : {}),
              ...rawFlag,
              ...folderFlag,
            },
          ];
          const updated = { ...galleryRef.current, slug, media };
          galleryRef.current = updated;
          change(updated);
          await persist(updated);
        } else if (file.type.startsWith("video/")) {
          const originalKey = await signed(file, file.name, "video", slug, sha256);
          setUploadStage("processing");
          setProcessingStartedAt(Date.now());
          patchQueue(queueId, { status: "processing", progress: 100 });
          const poster = await createVideoPoster(file);
          const posterSha256 = await fingerprint(poster);
          const posterKey = await signed(
            poster,
            `${file.name}.poster.jpg`,
            "video-poster",
            slug,
            posterSha256,
          );
          const media = [
            ...galleryRef.current.media,
            {
              id: crypto.randomUUID(),
              type: "video" as const,
              title: file.name.replace(/\.[^.]+$/, "") || (isBusiness(galleryRef.current) ? "Film" : "Wedding film"),
              alt: "",
              filename: file.name,
              sha256,
              crc32,
              size: file.size,
              originalKey,
              posterUrl: `${API}/media/${posterKey}`,
              ...rawFlag,
              ...folderFlag,
            },
          ];
          const updated = { ...galleryRef.current, slug, media };
          galleryRef.current = updated;
          change(updated);
          await persist(updated);
        }
        patchQueue(queueId, { status: "done", progress: 100 });
        queueFiles.current.delete(queueId);
      } catch (e) {
        patchQueue(queueId, { status: "failed", error: (e as Error).message });
      }
    }
    currentQueueId.current = null;
    setUploading(null);
    setProgress(0);
    setUploadStage("uploading");
    setProcessingStartedAt(null);
  }
  return (
    <main className="gm">
      <header>
        <div className="gm-brand">
          <b className="gm-seal">RZ</b>
          <button onClick={close}><GmIcon name="back" /> All galleries</button>
        </div>
        <div>
          <span className={`autosave-state is-${saveState}`}>
            {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? "Save failed" : ""}
          </span>
          <button onClick={() => void openPreview()}><GmIcon name="eye" /> Preview</button>
          <button onClick={() => void runHealthCheck()}><GmIcon name="check" /> {checkingHealth ? "Checking…" : "Health check"}</button>
          <button onClick={() => save(gallery, false)}>Save draft</button>
          <button className="primary" disabled={busy || publishingFilms} onClick={() => save(gallery, true)}>
            {publishingFilms ? "Processing films…" : busy ? "Publishing…" : "Publish gallery"}
          </button>
        </div>
      </header>
      {publishingFilms && (
        <aside className="publish-progress" role="status" aria-live="polite">
          <b className="processing-spinner" aria-hidden="true" />
          <div>
            <strong>Preparing your films for streaming</strong>
            <p>{readyFilms} of {films.length} ready · {formatElapsed(publishElapsed)} elapsed</p>
            <small>You can leave this page. Processing continues safely in the background.</small>
          </div>
          <div className="publish-progress-dots" aria-hidden="true"><i /><i /><i /></div>
        </aside>
      )}
      {checksumProgress && (
        <aside className="publish-progress" role="status" aria-live="polite">
          <b className="processing-spinner" aria-hidden="true" />
          <div>
            <strong>Preparing full-quality ZIP downloads</strong>
            <p>{checksumProgress.total - checksumProgress.done} files left to check</p>
            <small>One-time step for files uploaded before this update. Keep this page open until it finishes.</small>
          </div>
        </aside>
      )}
      {healthState && (
        <aside className={`health-panel ${healthState.ok ? "is-ok" : "is-error"}`}>
          <strong>{healthState.ok ? "Ready to publish" : "Needs attention"}</strong>
          {healthState.issues.length > 0 && <ul>{healthState.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
          <button aria-label="Dismiss" onClick={() => setHealthState(null)}><GmIcon name="close" /></button>
        </aside>
      )}
      {previewMode && galleryRef.current.previewToken && (
        <div className="preview-modal" role="dialog" aria-modal="true">
          <div className="preview-toolbar">
            <strong>Client preview</strong>
            <div>
              <button className={previewMode === "computer" ? "active" : ""} onClick={() => setPreviewMode("computer")}>Computer</button>
              <button className={previewMode === "phone" ? "active" : ""} onClick={() => setPreviewMode("phone")}>Phone</button>
              <button onClick={() => setPreviewMode(null)}>Close</button>
            </div>
          </div>
          <div className={`preview-device is-${previewMode}`}>
            <iframe
              title="Client gallery preview"
              src={`${window.location.origin}${BASE}/couple/?id=${encodeURIComponent(galleryRef.current.slug)}&preview=${encodeURIComponent(galleryRef.current.previewToken)}${brandQuery(galleryRef.current)}`}
            />
          </div>
        </div>
      )}
      <section className="gm-edit">
        <small>Gallery details</small>
        <h1>
          {business ? (
            gallery.title || "Gallery name"
          ) : (
            <>
              {gallery.partnerOne || "Partner one"} <i>&</i>{" "}
              {gallery.partnerTwo || "Partner two"}
            </>
          )}
        </h1>
        <article>
          <div className="gm-details-head">
            <h2>Story details</h2>
            <div className="gm-kind" role="radiogroup" aria-label="Gallery type">
              <button role="radio" aria-checked={!business} className={!business ? "active" : ""} onClick={() => set("kind", "wedding")}>Weddings</button>
              <button role="radio" aria-checked={business} className={business ? "active" : ""} onClick={() => set("kind", "business")}>Business</button>
            </div>
          </div>
          <div className="fields">
            {business ? (
              <label className="gm-field-wide">
                Gallery name
                <input
                  value={gallery.title || ""}
                  onChange={(e) => set("title", e.target.value)}
                  onFocus={() => setEditingName(true)}
                  onBlur={() => setEditingName(false)}
                />
              </label>
            ) : (
              <>
                <label>
                  Partner one
                  <input
                    value={gallery.partnerOne}
                    onChange={(e) => set("partnerOne", e.target.value)}
                    onFocus={() => setEditingName(true)}
                    onBlur={() => setEditingName(false)}
                  />
                </label>
                <label>
                  Partner two
                  <input
                    value={gallery.partnerTwo}
                    onChange={(e) => set("partnerTwo", e.target.value)}
                    onFocus={() => setEditingName(true)}
                    onBlur={() => setEditingName(false)}
                  />
                </label>
              </>
            )}
            <label>
              Location
              <input
                value={gallery.location}
                onChange={(e) => set("location", e.target.value)}
              />
            </label>
            <label>
              {business ? "Date" : "Wedding date"}
              <input
                type="date"
                value={gallery.weddingDate}
                onChange={(e) => set("weddingDate", e.target.value)}
              />
            </label>
            <div className="gm-field-wide gm-link">
              <label htmlFor="gallery-link">Gallery link</label>
              <div className="gm-link-row">
                <div className="gm-link-box">
                  <span>{SITE.replace("https://", "")}/</span>
                  <input
                    id="gallery-link"
                    value={linkDraft ?? currentLink}
                    placeholder="names-of-the-couple"
                    spellCheck={false}
                    onChange={(e) => {
                      setLinkState({});
                      setLinkDraft(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-"));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void changeLink();
                      if (e.key === "Escape") setLinkDraft(null);
                    }}
                  />
                </div>
                {linkChanged && (
                  <button className="gm-ghost" disabled={linkState.busy || saveState === "saving"} onClick={() => void changeLink()}>
                    {linkState.busy ? "Changing…" : "Change link"}
                  </button>
                )}
              </div>
              {linkState.note && <small>{linkState.note}</small>}
            </div>
          </div>
          <label>
            Opening note
            <textarea
              value={gallery.note}
              onChange={(e) => set("note", e.target.value)}
            />
          </label>
        </article>
        <article onMouseDown={startMarquee}>
          <div className="article-head">
            <div>
              <small>01</small>
              <h2>Photos & films</h2>
            </div>
          </div>
          {folderPanel}
          <label
            className={`media-dropzone ${dropActive ? "is-active" : ""} ${uploading ? "is-busy" : ""}`}
            onDragEnter={(event) => {
              event.preventDefault();
              setDropActive(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node))
                setDropActive(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDropActive(false);
              if (!uploading) void addFiles([...event.dataTransfer.files]);
            }}
          >
            <GmIcon name="upload" />
            <strong>
              {uploading ? "Uploading your files…" : folderMode && !openFolder ? "Open a folder to add files" : openFolder ? `Drop photos & films into ${openFolder.name || "this folder"}` : "Drop photos & films here"}
            </strong>
            <span>{uploading ? "You can add more once this batch finishes" : folderMode && !openFolder ? "New files go into the folder that is open" : "or click to choose · JPG, PNG, MP4, MOV"}</span>
            <input
              hidden
              multiple
              type="file"
              disabled={Boolean(uploading)}
              accept="image/*,video/*"
              onClick={(e) => {
                e.currentTarget.value = "";
              }}
              onChange={(e) => {
                const files = [...(e.currentTarget.files || [])];
                e.currentTarget.value = "";
                if (files.length) void addFiles(files);
              }}
            />
          </label>
          {queue.length > 0 && (
            <section className="upload-queue" role="status" aria-live="polite">
              <header>
                <div>
                  <strong>
                    {uploading
                      ? `Uploading ${queue.filter((item) => item.status === "done" || item.status === "skipped" || item.status === "failed").length + 1} of ${queue.length}`
                      : queue.some((item) => item.status === "failed")
                        ? "Some files need another try"
                        : "All files uploaded"}
                  </strong>
                  <small>
                    {queue.filter((item) => item.status === "queued").length} waiting ·{" "}
                    {queue.filter((item) => item.status === "done").length} done
                    {queue.some((item) => item.status === "failed") &&
                      ` · ${queue.filter((item) => item.status === "failed").length} failed`}
                  </small>
                </div>
                {!uploading && (
                  <div className="upload-queue-actions">
                    {queue.some((item) => item.status === "failed") && (
                      <button
                        onClick={() => {
                          const failed = queue.filter((item) => item.status === "failed" && queueFiles.current.has(item.id));
                          void addFiles(
                            failed.map((item) => queueFiles.current.get(item.id)!),
                            failed.map((item) => item.id),
                            failed.map((item) => Boolean(item.raw)),
                          );
                        }}
                      >
                        Retry failed
                      </button>
                    )}
                    <button onClick={() => { setQueue([]); queueFiles.current.clear(); }}>Clear</button>
                  </div>
                )}
              </header>
              <i className="upload-queue-total" style={{ width: `${Math.round(queue.reduce((sum, item) => sum + (item.status === "queued" ? 0 : item.status === "uploading" ? item.progress : 100), 0) / queue.length)}%` }} />
              <ol>
                {queue.map((item) => (
                  <li key={item.id} className={`is-${item.status}`}>
                    <span className="upload-queue-kind" aria-hidden="true">{item.kind === "photo" ? "IMG" : "FILM"}</span>
                    <div>
                      <strong title={item.name}>{item.name}</strong>
                      <small>
                        {item.status === "queued" && `Waiting · ${formatSize(item.size)}`}
                        {item.status === "uploading" && `Uploading · ${item.progress}% of ${formatSize(item.size)}`}
                        {item.status === "processing" && `Creating film cover · ${formatElapsed(elapsedSeconds)}`}
                        {item.status === "done" && "Uploaded"}
                        {item.status === "skipped" && "Already in this gallery · skipped"}
                        {item.status === "failed" && (item.error || "Upload failed")}
                      </small>
                      {item.status === "uploading" && <i style={{ width: `${item.progress}%` }} />}
                    </div>
                    <b className="upload-queue-state" aria-label={item.status}>
                      {item.status === "done" ? "✓" : item.status === "failed" ? "!" : item.status === "skipped" ? "–" : item.status === "queued" ? "" : <span className="processing-spinner" />}
                    </b>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <div className="media-section-title">
            <div>
              <small>Photography</small>
              <strong>
                {photoIds.length} photos
              </strong>
            </div>
            <span>Drag to reorder · ⌘-click or drag a box to pick several · First photo is the cover</span>
          </div>
          {pickedBar(photoIds)}
          <div className="gm-photos">
            {gallery.media
              .filter((x) => x.type === "photo" && !x.raw && inView(x))
              .map((p, i) => (
                <figure
                  key={p.id}
                  className={sortClass(p.id)}
                  {...sortable(p.id, photoIds)}
                  title="Drag to reorder · ⌘-click to pick several"
                >
                  <img src={p.url} />
                  {i === 0 && shownView === "all" && <span>Cover</span>}
                  {shownView === "all" && folderOf(p) && <em className="gm-folder-tag">{folderOf(p)!.name}</em>}
                  <b className="media-ready-badge">Ready</b>
                  <button
                    onClick={() =>
                      void updateMedia(
                        galleryRef.current.media.filter(
                          (item) => item.id !== p.id,
                        ),
                      )
                    }
                    aria-label={`Remove ${p.filename}`}
                  >
                    ×
                  </button>
                </figure>
              ))}
          </div>
          <div className="media-section-title films-title">
            <div>
              <small>Films</small>
              <strong>
                {gallery.media.filter((item) => item.type === "video" && !item.raw && inView(item)).length} films
              </strong>
            </div>
            <span>
              {folderMode
                ? openFolder
                  ? `Background here = the film that plays inside ${openFolder.name || "this folder"}`
                  : "Background here = the Films page before choosing a folder"
                : "Every film includes a cover"}
            </span>
          </div>
          {gallery.media
            .filter((x) => x.type === "video" && !x.raw && inView(x))
            .map((v) => (
              <div
                className={`film ${v.assetId && !v.playbackId ? "is-processing" : ""}`}
                key={v.id}
                draggable
                onDragStart={() => setDraggedMediaIds([v.id])}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => moveMedia(v.id)}
                title="Drag to reorder"
              >
                <div className="film-poster">
                  {v.posterUrl ? (
                    <img src={v.posterUrl} alt="" style={framed(v.posterPosition, v.posterZoom)} />
                  ) : v.playbackId ? (
                    <img
                      src={`https://image.mux.com/${v.playbackId}/thumbnail.webp?time=0&width=360&fit_mode=smartcrop`}
                      alt=""
                    />
                  ) : (
                    <b className="processing-spinner" aria-hidden="true" />
                  )}
                </div>
                <div className="film-copy">
                  <input
                    aria-label="Film title"
                    value={v.title}
                    onChange={(event) => {
                      const media = galleryRef.current.media.map((item) =>
                        item.id === v.id
                          ? { ...item, title: event.target.value }
                          : item,
                      );
                      const updated = { ...galleryRef.current, media };
                      galleryRef.current = updated;
                      change(updated);
                    }}
                    onBlur={() => void persist(galleryRef.current)}
                  />
                  {folderMode && (
                    <label className={`film-folder ${isUnsorted(v) ? "is-unsorted" : ""}`}>
                      <GmIcon name="folder" />
                      <select
                        aria-label="Folder"
                        value={folderIdSet.has(v.folderId || "") ? v.folderId : ""}
                        onChange={(event) => moveToFolder([v.id], event.target.value)}
                      >
                        {isUnsorted(v) && <option value="">Choose a folder</option>}
                        {folders.map((folder) => (
                          <option key={folder.id} value={folder.id}>{folder.name || "Untitled"}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <small className={`media-status ${v.playbackId ? "is-ready" : v.assetId ? "is-processing" : "is-uploaded"}`}>
                    {v.playbackId ? "Ready" : v.assetId ? (videoStates[v.id] || "Processing") : "Uploaded · waiting for publish"}
                  </small>
                  {!v.assetId && (
                    <small>
                      Ready in draft · Streaming starts only when you publish
                    </small>
                  )}
                  {v.assetId && !v.playbackId && (
                    <small>
                      {formatMuxState(videoStates[v.id] || "preparing")} in the
                      background · Safe to close this page
                    </small>
                  )}
                </div>
                <div className="film-actions">
                  {(() => {
                    // With folders: inside a folder chip the button sets that folder's background;
                    // under "All" it sets the main Films page background (shown before a folder is opened).
                    const folder = openFolder && folderOf(v)?.id === openFolder.id ? openFolder : undefined,
                      siblings = gallery.media.filter((item) => item.type === "video" && !item.raw && (!folder || item.folderId === folder.id)),
                      chosen = folder ? folder.featuredVideoId : gallery.featuredVideoId,
                      featured = chosen === v.id || ((!chosen || !siblings.some((item) => item.id === chosen)) && siblings[0]?.id === v.id);
                    return (
                      <button
                        className={featured ? "is-featured-film" : ""}
                        onClick={() => {
                          const updated = folder
                            ? { ...galleryRef.current, folders: folders.map((item) => (item.id === folder.id ? { ...item, featuredVideoId: v.id } : item)) }
                            : { ...galleryRef.current, featuredVideoId: v.id };
                          galleryRef.current = updated;
                          change(updated);
                          void persist(updated);
                        }}
                      >
                        {folder
                          ? featured ? `Background of ${folder.name} ✓` : `Set as ${folder.name} background`
                          : folderMode
                            ? featured ? "Main background ✓" : "Set as main background"
                            : featured ? "Background film ✓" : "Set as background"}
                      </button>
                    );
                  })()}
                  {v.posterUrl && (
                    <button
                      onClick={() => {
                        setCoverDraft({ url: v.posterUrl!, position: v.posterPosition || "50% 50%", zoom: v.posterZoom || 1 });
                        setCoverFor(v.id);
                      }}
                    >
                      Adjust position
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setCoverDraft(null);
                      setCoverFor(v.id);
                    }}
                  >
                    Choose cover
                  </button>
                  <button
                    onClick={() =>
                      void updateMedia(
                        galleryRef.current.media.filter(
                          (item) => item.id !== v.id,
                        ),
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
        </article>
        {business && (
          <article className="gm-raw" onMouseDown={startMarquee}>
            <div className="article-head">
              <div>
                <small>02</small>
                <h2>Raw materials</h2>
                <p>Photos and videos together in one gallery. The client only sees this section once you add files.</p>
              </div>
            </div>
            {folderMode && <div className="gm-folders is-on is-compact">{folderChips}</div>}
            <label
              className={`media-dropzone ${rawDropActive ? "is-active" : ""} ${uploading ? "is-busy" : ""}`}
              onDragEnter={(event) => {
                event.preventDefault();
                setRawDropActive(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node))
                  setRawDropActive(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setRawDropActive(false);
                if (!uploading) void addFiles([...event.dataTransfer.files], undefined, true);
              }}
            >
              <GmIcon name="upload" />
              <strong>{uploading ? "Uploading your files…" : folderMode && !openFolder ? "Open a folder to add files" : openFolder ? `Drop raw files into ${openFolder.name || "this folder"}` : "Drop raw photos & videos here"}</strong>
              <span>{uploading ? "You can add more once this batch finishes" : "or click to choose · JPG, PNG, MP4, MOV"}</span>
              <input
                hidden
                multiple
                type="file"
                disabled={Boolean(uploading)}
                accept="image/*,video/*"
                onClick={(e) => {
                  e.currentTarget.value = "";
                }}
                onChange={(e) => {
                  const files = [...(e.currentTarget.files || [])];
                  e.currentTarget.value = "";
                  if (files.length) void addFiles(files, undefined, true);
                }}
              />
            </label>
            <div className="media-section-title">
              <div>
                <small>Raw materials</small>
                <strong>
                  {rawMedia.filter((item) => item.type === "photo").length} photos ·{" "}
                  {rawMedia.filter((item) => item.type === "video").length} videos
                </strong>
              </div>
              <span>Drag to reorder · ⌘-click or drag a box to pick several</span>
            </div>
            {pickedBar(rawIds)}
            <div className="gm-photos">
              {rawMedia.map((item) => (
                <figure
                  key={item.id}
                  className={sortClass(item.id, item.type === "video" ? "is-video" : "")}
                  {...sortable(item.id, rawIds)}
                  title="Drag to reorder · ⌘-click to pick several"
                >
                  <img src={item.type === "photo" ? item.url : item.posterUrl} alt="" />
                  {item.type === "video" && <span>Video</span>}
                  {shownView === "all" && folderOf(item) && <em className="gm-folder-tag">{folderOf(item)!.name}</em>}
                  <b className="media-ready-badge">
                    {item.type === "photo" || item.playbackId ? "Ready" : item.assetId ? "Processing" : "Uploaded"}
                  </b>
                  <button
                    onClick={() =>
                      void updateMedia(
                        galleryRef.current.media.filter(
                          (media) => media.id !== item.id,
                        ),
                      )
                    }
                    aria-label={`Remove ${item.filename}`}
                  >
                    ×
                  </button>
                </figure>
              ))}
            </div>
          </article>
        )}
        <article className="gallery-covers-editor">
          <div className="article-head">
            <div>
              <small>{business ? "03" : "02"}</small>
              <h2>Gallery covers</h2>
              <p>
                Choose one image for computers and one for phones. If you leave
                either empty, the gallery automatically uses the first available
                photo or film cover.
              </p>
            </div>
          </div>
          <div className="gallery-cover-cards">
            {(
              [
                ["computerCoverUrl", "Computer cover"],
                ["phoneCoverUrl", "Phone cover"],
              ] as const
            ).map(([field, label]) => {
              const selected = gallery[field],
                position = field === "phoneCoverUrl" ? gallery.phoneCoverPosition : gallery.computerCoverPosition,
                zoom = field === "phoneCoverUrl" ? gallery.phoneCoverZoom : gallery.computerCoverZoom,
                shown = selected || automaticCover;
              return (
                <section key={field}>
                  <div className={`gallery-cover-preview ${field === "phoneCoverUrl" ? "is-phone" : ""}`}>
                    {shown && <img src={shown} alt="" style={framed(position, zoom)} />}
                    <span>{selected ? "Selected" : "Automatic default"}</span>
                  </div>
                  <h3>{label}</h3>
                  <div className="gallery-cover-buttons">
                    <button onClick={() => setGalleryCoverFor(field)}>
                      {selected ? "Change cover" : "Choose cover"}
                    </button>
                    {shown && (
                      <button onClick={() => setGalleryFraming({ field, url: shown, saveUrl: selected, position: position || "50% 50%", zoom: zoom || 1 })}>
                        Adjust position
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </article>
        {marquee && <div className="gm-marquee" style={marquee} />}
        {coverFor && coverDraft && (
          <div className="cover-picker" onClick={() => setCoverFor(null)}>
            <section className="cover-framing" onClick={(event) => event.stopPropagation()}>
              <div>
                <div>
                  <small>{coverFor.startsWith("folder:") ? "Folder cover" : "Film cover"}</small>
                  <h2>Position the photograph</h2>
                </div>
                <button aria-label="Close" onClick={() => setCoverFor(null)}><GmIcon name="close" /></button>
              </div>
              <CoverFramer
                url={coverDraft.url}
                position={coverDraft.position}
                zoom={coverDraft.zoom}
                hint="Drag to position · Scroll or use the slider to zoom · The frame matches the film card your client sees"
                onChange={(next) => setCoverDraft({ ...coverDraft, ...next })}
              />
              <div className="cover-framing-actions">
                <button onClick={() => setCoverDraft(null)}>Choose another photo</button>
                <button onClick={() => setCoverDraft({ ...coverDraft, position: "50% 50%", zoom: 1 })}>Reset</button>
                <button
                  className="is-primary"
                  onClick={() => selectVideoCover(coverFor, coverDraft.url, coverDraft.position, coverDraft.zoom)}
                >
                  Save cover
                </button>
              </div>
            </section>
          </div>
        )}
        {coverFor && !coverDraft && (() => {
          const coverFolder = coverFor.startsWith("folder:") ? folders.find((folder) => `folder:${folder.id}` === coverFor) : undefined,
            folderFilms = coverFolder ? gallery.media.filter((item) => item.folderId === coverFolder.id && item.type === "video" && item.playbackId) : [],
            film = coverFolder
              ? folderFilms.find((item) => item.id === coverFolder.featuredVideoId) || folderFilms[0]
              : gallery.media.find((item) => item.id === coverFor),
            photos = gallery.media.filter((item) => item.type === "photo" && item.url),
            source = film?.playbackId ? coverSource : "photos";
          return (
            <div className="cover-picker" onClick={() => setCoverFor(null)}>
              <section className="film-cover-picker" onClick={(event) => event.stopPropagation()}>
                <div>
                  <div>
                    <small>{coverFolder ? `${coverFolder.name} · folder cover` : "Film cover"}</small>
                    <h2>{source === "frames" ? "Choose a frame" : "Choose a photograph"}</h2>
                  </div>
                  <button aria-label="Close" onClick={() => setCoverFor(null)}><GmIcon name="close" /></button>
                </div>
                <div className="cover-source">
                  {film?.playbackId && (
                    <div className="gm-kind" role="tablist" aria-label="Cover source">
                      <button role="tab" aria-selected={source === "frames"} className={source === "frames" ? "active" : ""} onClick={() => setCoverSource("frames")}>From the film</button>
                      <button role="tab" aria-selected={source === "photos"} className={source === "photos" ? "active" : ""} onClick={() => setCoverSource("photos")}>Gallery photos</button>
                    </div>
                  )}
                  <label className="cover-upload cover-picker-upload">
                    <GmIcon name="upload" /> {coverUploading ? "Uploading…" : "Upload a new photo"}
                    <input hidden type="file" accept="image/*" disabled={coverUploading} onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      void uploadCoverPhoto(file, (url) => setCoverDraft({ url, position: "50% 50%", zoom: 1 }));
                    }} />
                  </label>
                </div>
                {source === "frames" && film?.playbackId ? (
                  <FramePicker
                    key={film.id}
                    playbackId={film.playbackId}
                    onPick={(url) => setCoverDraft({ url, position: "50% 50%", zoom: 1 })}
                  />
                ) : photos.length ? (
                  <div className="cover-options">
                    {photos.map((photo) => (
                      <button
                        key={photo.id}
                        onClick={() => setCoverDraft({ url: photo.url!, position: "50% 50%", zoom: 1 })}
                      >
                        <img src={photo.url} alt={photo.alt} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="cover-picker-empty">
                    No photographs in this gallery yet. Upload a new photo{film?.playbackId ? " or choose a frame from the film" : ""}.
                  </p>
                )}
                <button
                  className="automatic-cover"
                  onClick={() => selectVideoCover(coverFor)}
                >
                  {coverFolder ? "Use automatic cover" : "Use automatic film thumbnail"}
                </button>
              </section>
            </div>
          );
        })()}
        {galleryFraming && (
          <div className="cover-picker" onClick={() => setGalleryFraming(null)}>
            <section className="cover-framing" onClick={(event) => event.stopPropagation()}>
              <div>
                <div>
                  <small>Gallery cover</small>
                  <h2>Position the {galleryFraming.field === "phoneCoverUrl" ? "phone" : "computer"} cover</h2>
                </div>
                <button aria-label="Close" onClick={() => setGalleryFraming(null)}><GmIcon name="close" /></button>
              </div>
              <CoverFramer
                url={galleryFraming.url}
                position={galleryFraming.position}
                zoom={galleryFraming.zoom}
                aspect={galleryFraming.field === "phoneCoverUrl" ? 9 / 19.5 : 16 / 9}
                hint={`Drag to position · Scroll or use the slider to zoom · The frame matches a ${galleryFraming.field === "phoneCoverUrl" ? "phone" : "computer"} screen`}
                onChange={(next) => setGalleryFraming({ ...galleryFraming, ...next })}
              />
              <div className="cover-framing-actions">
                <button
                  onClick={() => {
                    setGalleryCoverFor(galleryFraming.field);
                    setGalleryFraming(null);
                  }}
                >
                  Choose another photo
                </button>
                <button onClick={() => setGalleryFraming({ ...galleryFraming, position: "50% 50%", zoom: 1 })}>Reset</button>
                <button
                  className="is-primary"
                  onClick={() => selectGalleryCover(galleryFraming.field, galleryFraming.saveUrl, galleryFraming.position, galleryFraming.zoom)}
                >
                  Save cover
                </button>
              </div>
            </section>
          </div>
        )}
        {galleryCoverFor && (
          <div
            className="cover-picker"
            onClick={() => setGalleryCoverFor(null)}
          >
            <section onClick={(event) => event.stopPropagation()}>
              <div>
                <div>
                  <small>Gallery cover</small>
                  <h2>
                    Choose the {galleryCoverFor === "phoneCoverUrl" ? "phone" : "computer"} cover
                  </h2>
                </div>
                <button aria-label="Close" onClick={() => setGalleryCoverFor(null)}><GmIcon name="close" /></button>
              </div>
              <label className="cover-upload cover-picker-upload">
                <GmIcon name="upload" /> {coverUploading ? "Uploading…" : "Upload a new photo"}
                <input hidden type="file" accept="image/*" disabled={coverUploading} onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  void uploadCoverPhoto(file, (url) => {
                    setGalleryFraming({ field: galleryCoverFor, url, saveUrl: url, position: "50% 50%", zoom: 1 });
                    setGalleryCoverFor(null);
                  });
                }} />
              </label>
              {coverCandidates.length > 0 && <p className="cover-picker-or">Or choose a photograph from this gallery</p>}
              <div className="cover-options">
                {coverCandidates.map((candidate) => (
                  <button
                    key={candidate.id}
                    onClick={() => {
                      setGalleryFraming({ field: galleryCoverFor, url: candidate.url!, saveUrl: candidate.url, position: "50% 50%", zoom: 1 });
                      setGalleryCoverFor(null);
                    }}
                  >
                    <img src={candidate.url} alt={candidate.alt} />
                  </button>
                ))}
              </div>
              {!coverCandidates.length && (
                <p>Upload a photograph or film first, then choose it here.</p>
              )}
              <button
                className="automatic-cover"
                onClick={() => selectGalleryCover(galleryCoverFor)}
              >
                Use automatic default
              </button>
            </section>
          </div>
        )}
        {gallery.slug && (
          <article className="danger-zone">
            <div>
              <small>Permanent action</small>
              <h2>Delete this gallery</h2>
              <p>
                Remove the gallery and all of its uploaded photos and films from
                storage.
              </p>
            </div>
            <button
              disabled={deleting || busy || Boolean(uploading)}
              onClick={deleteGallery}
            >
              {deleting ? "Deleting…" : "Delete entire gallery"}
            </button>
          </article>
        )}
        {notice && (
          <aside>
            {notice}
            {gallery.published && (
              <a href={`${SITE}/${encodeURIComponent(gallery.slug)}`} target="_blank">
                Open gallery ↗
              </a>
            )}
          </aside>
        )}
      </section>
    </main>
  );
}

// Link previews (WhatsApp etc.) get a 4:3 landscape crop of the cover. Same
// cover choice as the media API's galleryCover(); cropped like the client sees
// it. `key` records what the stored image was made from ("|4" = this format).
function shareSpec(gallery: Gallery) {
  const cover =
    gallery.computerCoverUrl ||
    gallery.phoneCoverUrl ||
    gallery.media.find((item) => item.type === "photo" && item.url)?.url ||
    gallery.media.find((item) => item.type === "video" && item.posterUrl)?.posterUrl ||
    "";
  const [position, zoom] =
    cover === gallery.computerCoverUrl
      ? [gallery.computerCoverPosition, gallery.computerCoverZoom]
      : cover === gallery.phoneCoverUrl
        ? [gallery.phoneCoverPosition, gallery.phoneCoverZoom]
        : [undefined, undefined];
  return {
    cover,
    position,
    zoom,
    key: `${cover}|${isBusiness(gallery) ? "omni" : "rz"}|${position || "50% 50%"}|${zoom || 1}|4`,
  };
}

// Same crop everywhere a framed cover is shown: object-position picks the spot,
// the zoom scales around that same spot (the parent clips).
function framed(position?: string, zoom?: number): CSSProperties | undefined {
  if (!position && !(zoom && zoom > 1)) return undefined;
  return zoom && zoom > 1
    ? { objectPosition: position || "50% 50%", transform: `scale(${zoom})`, transformOrigin: position || "50% 50%" }
    : { objectPosition: position };
}

const MAX_ZOOM = 3;

// Pick a still from a Mux film: scrub to any moment, or jump with the frame strip.
// Mux renders the still at full resolution (image.mux.com, public playback IDs).
type Storyboard = { duration: number; tile_width: number; tile_height: number; tiles: { start: number }[] };
const muxStill = (playbackId: string, time: number, width?: number) =>
  `https://image.mux.com/${playbackId}/thumbnail.jpg?time=${time.toFixed(2)}${width ? `&width=${width}` : ""}`;
const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
function FramePicker({ playbackId, onPick }: { playbackId: string; onPick: (url: string) => void }) {
  const [board, setBoard] = useState<Storyboard | null>(null),
    [failed, setFailed] = useState(false),
    [time, setTime] = useState(0),
    [shown, setShown] = useState(0),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let stopped = false;
    fetch(`https://image.mux.com/${playbackId}/storyboard.json`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((value: Storyboard) => {
        if (stopped) return;
        setBoard(value);
        const start = Math.min(value.duration / 3, 5);
        setTime(start);
        setShown(start);
      })
      .catch(() => !stopped && setFailed(true));
    return () => {
      stopped = true;
    };
  }, [playbackId]);
  // Fetch a new still only once scrubbing pauses.
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(time), 140);
    return () => window.clearTimeout(timer);
  }, [time]);
  if (failed) return <p className="cover-picker-empty">This film&apos;s frames are not available yet. Try again once it has finished processing.</p>;
  if (!board) return <p className="cover-picker-empty">Loading the film&apos;s frames…</p>;
  const duration = board.duration,
    step = 1 / 25,
    strip = Array.from({ length: 10 }, (_, index) => (duration * (index + 0.5)) / 10),
    move = (value: number) => setTime(Math.min(Math.max(value, 0), Math.max(duration - 0.05, 0)));
  return (
    <div className="frame-picker">
      <div className="frame-stage" style={{ aspectRatio: `${board.tile_width} / ${board.tile_height}` }}>
        <img
          src={muxStill(playbackId, shown, 1280)}
          alt={`Frame at ${clock(shown)}`}
          onLoad={() => setLoading(false)}
          onLoadStart={() => setLoading(true)}
          className={loading ? "is-loading" : ""}
        />
      </div>
      <div className="frame-strip">
        {strip.map((at) => (
          <button
            key={at}
            className={Math.abs(at - time) < duration / 20 ? "active" : ""}
            onClick={() => {
              setLoading(true);
              move(at);
            }}
          >
            <img src={muxStill(playbackId, at, 240)} alt={`Frame at ${clock(at)}`} loading="lazy" />
          </button>
        ))}
      </div>
      <div className="frame-scrub">
        <button aria-label="Previous frame" onClick={() => move(time - step)}>‹</button>
        <input
          type="range"
          min={0}
          max={duration}
          step={step}
          value={time}
          aria-label="Moment in the film"
          onChange={(event) => {
            setLoading(true);
            move(Number(event.target.value));
          }}
        />
        <button aria-label="Next frame" onClick={() => move(time + step)}>›</button>
        <output>{clock(time)}</output>
      </div>
      <div className="frame-actions">
        <span>Drag the slider or use ‹ › to fine-tune, one frame at a time</span>
        <button className="is-primary" onClick={() => onPick(muxStill(playbackId, time, 1600))}>Use this frame</button>
      </div>
    </div>
  );
}

// Drag the photo to choose what stays in frame; scroll, pinch or the slider to
// zoom. `aspect` is the shape the client sees: film cards are 1.626:1, gallery
// covers fill a computer or phone screen.
function CoverFramer({
  url,
  position,
  zoom,
  aspect = 1.626,
  hint,
  onChange,
}: {
  url: string;
  position: string;
  zoom: number;
  aspect?: number;
  hint: string;
  onChange: (frame: { position: string; zoom: number }) => void;
}) {
  const frame = useRef<HTMLDivElement | null>(null),
    [natural, setNatural] = useState<{ width: number; height: number } | null>(null),
    [dragging, setDragging] = useState(false),
    [x, y] = position.split(" ").map((value) => parseFloat(value)),
    latest = useRef({ position, zoom, onChange });
  latest.current = { position, zoom, onChange };
  const setZoom = (value: number) =>
    latest.current.onChange({
      position: latest.current.position,
      zoom: Math.round(Math.min(MAX_ZOOM, Math.max(1, value)) * 100) / 100,
    });
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Native listener: React's wheel handler is passive and can't stop the page scrolling.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      setZoom(latest.current.zoom * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);
  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!frame.current || !natural) return;
    event.preventDefault();
    const box = frame.current.getBoundingClientRect(),
      scale = Math.max(box.width / natural.width, box.height / natural.height) * zoom,
      spareX = natural.width * scale - box.width,
      spareY = natural.height * scale - box.height,
      startX = event.clientX,
      startY = event.clientY;
    const clamp = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
    const onMove = (move: PointerEvent) =>
      onChange({
        position: `${spareX > 1 ? clamp(x - ((move.clientX - startX) / spareX) * 100) : 50}% ${spareY > 1 ? clamp(y - ((move.clientY - startY) / spareY) * 100) : 50}%`,
        zoom,
      });
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    setDragging(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }
  return (
    <>
      <div
        className={`cover-framer ${dragging ? "is-dragging" : ""} ${aspect < 1 ? "is-tall" : ""}`}
        ref={frame}
        style={{ aspectRatio: String(aspect) }}
        onPointerDown={onPointerDown}
      >
        <img
          src={url}
          alt=""
          draggable={false}
          style={framed(position, zoom) || { objectPosition: position }}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
        <span className="cover-framer-grid" aria-hidden="true" />
      </div>
      <div className="cover-zoom">
        <button type="button" aria-label="Zoom out" onClick={() => setZoom(zoom - 0.1)}>−</button>
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          aria-label="Zoom"
          onChange={(event) => setZoom(Number(event.currentTarget.value))}
        />
        <button type="button" aria-label="Zoom in" onClick={() => setZoom(zoom + 0.1)}>+</button>
        <output>{Math.round(zoom * 100)}%</output>
      </div>
      <p className="cover-framer-hint">{hint}</p>
    </>
  );
}

// Link-preview image: the cover as a 4:3 landscape, cropped like the client
// sees it (WhatsApp crops tall images). The brand mark comes from the share
// page's icon, which chat apps show beside the link.
async function renderShareImage(coverUrl: string, position?: string, zoom?: number) {
  const load = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Image failed to load"));
      image.src = src;
    });
  const cover = await load(coverUrl),
    canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 900;
  // Same crop as object-fit: cover + object-position + the framer's zoom.
  const [x, y] = (position || "50% 50%").split(" ").map((value) => parseFloat(value) / 100),
    scale = Math.max(canvas.width / cover.naturalWidth, canvas.height / cover.naturalHeight) * Math.max(1, zoom || 1),
    width = cover.naturalWidth * scale,
    height = cover.naturalHeight * scale;
  const context = canvas.getContext("2d")!;
  context.drawImage(cover, -x * (width - canvas.width), -y * (height - canvas.height), width, height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Preview image failed"))), "image/jpeg", 0.88),
  );
}

// Width / height, stored so the client grid can lay out before images arrive.
async function imageRatio(blob: Blob) {
  try {
    const bitmap = await createImageBitmap(blob),
      ratio = Math.round((bitmap.width / bitmap.height) * 10000) / 10000;
    bitmap.close();
    return ratio > 0 && Number.isFinite(ratio) ? ratio : undefined;
  } catch {
    return undefined;
  }
}

async function resize(file: File) {
  const bitmap = await createImageBitmap(file),
    max = 2400,
    scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height)),
    canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("Image processing failed")),
      "image/jpeg",
      0.86,
    ),
  );
}

function formatSize(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatElapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatMuxState(state: string) {
  return state === "transcoding"
    ? "Transcoding"
    : state === "ingesting"
      ? "Preparing"
      : "Processing";
}

async function createVideoPoster(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    const frameReady = await new Promise<boolean>((resolve) => {
      let finished = false;
      const finish = (ready: boolean) => {
        if (finished) return;
        finished = true;
        window.clearTimeout(timeout);
        resolve(ready && video.videoWidth > 0 && video.videoHeight > 0);
      };
      const timeout = window.setTimeout(() => finish(video.readyState >= 2), 12000);
      video.onerror = () => finish(false);
      video.onseeked = () => finish(true);
      video.onloadeddata = () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0.04) {
          finish(true);
          return;
        }
        try {
          video.currentTime = Math.min(0.1, Math.max(0.01, video.duration / 100));
          window.setTimeout(() => finish(video.readyState >= 2), 1500);
        } catch {
          finish(true);
        }
      };
      video.load();
    });
    if (!frameReady) return createFallbackVideoPoster();
    const max = 1600,
      scale = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight)),
      canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas
      .getContext("2d")!
      .drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Could not create cover")),
        "image/jpeg",
        0.86,
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function createFallbackVideoPoster() {
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 900;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#eee7de";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = "#8f7b69";
  context.lineWidth = 2;
  context.beginPath();
  context.arc(800, 420, 76, 0, Math.PI * 2);
  context.stroke();
  context.fillStyle = "#2a241f";
  context.textAlign = "center";
  context.font = "600 58px Georgia, serif";
  context.fillText("RZ", 800, 440);
  context.fillStyle = "#74685d";
  context.font = "28px Arial, sans-serif";
  context.fillText("WEDDING FILM", 800, 555);
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("Could not create cover")),
      "image/jpeg",
      0.86,
    ),
  );
}

const gmIcons = {
  plus: "M12 5v14M5 12h14",
  folder: "M3 7.5A1.5 1.5 0 0 1 4.5 6h4.4l1.8 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z",
  trash: "M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5",
  link: "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  upload: "M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v4h16v-4",
  close: "M6 6l12 12M18 6 6 18",
  back: "M19 12H5m6-6-6 6 6 6",
  check: "M5 12.5l4.5 4.5L19 7",
};

function GmIcon({ name }: { name: keyof typeof gmIcons }) {
  return (
    <svg className="gm-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={name === "more" ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={gmIcons[name]} />
    </svg>
  );
}
