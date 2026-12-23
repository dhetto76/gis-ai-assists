import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Paperclip, X } from 'lucide-react';
import { api } from './api';
import type { Attachment } from './types';

/** Pictures and text files (.txt, .csv) a person pastes (Ctrl+V), drops or picks before sending a request or follow-up. */
const MAX_PICTURES = 6;
const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
type Picture = { file: File; url: string };
const MAX_FILES = 5;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Judged by name: Windows gives .csv different types depending on whether Excel is installed. */
const isTextFile = (f: File) => /\.(txt|csv)$/i.test(f.name);
const fileSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
/** "2 pictures and 1 file"; empty when nothing is attached. */
const attachedLabel = (pictures: number, files: number) => [[pictures, 'picture'] as const, [files, 'file'] as const].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' and ');

const readAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error(`Could not read ${file.name || 'the file'}.`)); reader.readAsDataURL(file);
});

export function useAttachments() {
  const [pictures, setPictures] = useState<Picture[]>([]); const [files, setFiles] = useState<File[]>([]); const [problem, setProblem] = useState('');
  const latest = useRef({ pictures, files }); latest.current = { pictures, files };
  useEffect(() => () => latest.current.pictures.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = useCallback((added: File[]) => {
    if (!added.length) return;
    const notes: string[] = []; const images: File[] = []; const texts: File[] = [];
    for (const file of added) {
      const name = file.name || 'A picture';
      if (isTextFile(file)) { if (!file.size) notes.push(`${name} is empty.`); else if (file.size > MAX_FILE_BYTES) notes.push(`${name} is larger than 2 MB.`); else texts.push(file); }
      else if (!TYPES.includes(file.type)) notes.push(`${name} cannot be attached: use a picture (PNG, JPEG, GIF, WebP) or a .txt or .csv file.`);
      else if (file.size > MAX_BYTES) notes.push(`${name} is larger than 8 MB.`);
      else images.push(file);
    }
    const now = latest.current; const pictureRoom = MAX_PICTURES - now.pictures.length; const fileRoom = MAX_FILES - now.files.length;
    if (images.length > pictureRoom) notes.push(`${MAX_PICTURES} pictures at most.`);
    if (texts.length > fileRoom) notes.push(`${MAX_FILES} files at most.`);
    const next = { pictures: [...now.pictures, ...images.slice(0, pictureRoom).map((file) => ({ file, url: URL.createObjectURL(file) }))], files: [...now.files, ...texts.slice(0, fileRoom)] };
    latest.current = next; setPictures(next.pictures); setFiles(next.files); setProblem(notes.join(' '));
  }, []);
  const removePicture = (index: number) => { URL.revokeObjectURL(pictures[index]?.url); setPictures(pictures.filter((_, i) => i !== index)); };
  const removeFile = (index: number) => setFiles(files.filter((_, i) => i !== index));
  const clear = () => { pictures.forEach((p) => URL.revokeObjectURL(p.url)); setPictures([]); setFiles([]); setProblem(''); };
  /** Uploads everything attached and returns what to send with the request or follow-up, in order. */
  const upload = async () => {
    const screenshots: string[] = []; const sent: { name: string; original: string }[] = [];
    for (const p of pictures) screenshots.push((await api.uploadScreenshot(await readAsDataUrl(p.file))).name);
    for (const f of files) sent.push({ name: (await api.uploadAttachment(f.name, await readAsDataUrl(f))).name, original: f.name });
    return { screenshots, files: sent };
  };

  /** Put on a textarea: Ctrl+V of a screenshot or a copied file attaches it; pasted text works as usual. */
  const onPaste = (e: React.ClipboardEvent) => {
    const pasted = [...e.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (pasted.some((f) => f.type.startsWith('image/') || isTextFile(f))) { e.preventDefault(); add(pasted); }
  };
  /** Any dropped file is taken here, also one that is refused: otherwise the browser would leave the page to open it. */
  const onDrop = (e: React.DragEvent) => { const dropped = [...e.dataTransfer.files]; if (dropped.length) { e.preventDefault(); add(dropped); } };
  const onDragOver = (e: React.DragEvent) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) e.preventDefault(); };
  return { pictures, files, problem, label: attachedLabel(pictures.length, files.length), full: pictures.length >= MAX_PICTURES && files.length >= MAX_FILES,
    all: () => [...pictures.map((p) => p.file), ...files], add, removePicture, removeFile, clear, upload, onPaste, onDrop, onDragOver };
}
type Attachments = ReturnType<typeof useAttachments>;

/** The attach button: opens the file picker for pictures and .txt/.csv files. */
export function AttachButton({ attachments, disabled }: { attachments: Attachments; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null); const { add, full } = attachments;
  const hint = full ? `${MAX_PICTURES} pictures and ${MAX_FILES} files at most` : 'Attach a picture or a .txt or .csv file (or paste a screenshot with Ctrl+V)';
  return <>
    <button type="button" className="attach" disabled={disabled || full} title={hint} aria-label={hint} onClick={() => input.current?.click()}><Paperclip size={16}/></button>
    <input ref={input} type="file" accept={[...TYPES, '.txt', '.csv'].join(',')} multiple hidden onChange={(e) => { add([...(e.target.files || [])]); e.target.value = ''; }}/>
  </>;
}

/** Pictures and files waiting to be sent, each with a remove button. */
export function AttachmentTray({ attachments, disabled }: { attachments: Attachments; disabled?: boolean }) {
  const { pictures, files, removePicture, removeFile } = attachments;
  if (!pictures.length && !files.length) return null;
  return <div className="picture-tray">{pictures.map((p, i) => <figure key={p.url}><img src={p.url} alt={`Picture ${i + 1} to send`}/><button type="button" disabled={disabled} title="Remove" onClick={() => removePicture(i)}><X size={12}/></button></figure>)}
    {files.map((f, i) => <span className="file-chip" key={`${i}-${f.name}`}><FileText size={15}/><b title={f.name}>{f.name}</b><small>{fileSize(f.size)}</small><button type="button" disabled={disabled} title="Remove" aria-label={`Remove ${f.name}`} onClick={() => removeFile(i)}><X size={13}/></button></span>)}
    {pictures.length > 0 && <small className="tray-note">Pictures are shared as they are. Crop out passwords and personal data.</small>}
    {files.length > 0 && <small className="tray-note">Files are shared with every column. Passwords and keys that are recognised are replaced with [REDACTED]; remove personal data first.</small>}</div>;
}

/** Files already sent with a question or follow-up. Click one to open it as text. */
export function SentFiles({ files }: { files?: Attachment[] }) {
  if (!files?.length) return null;
  return <div className="sent-files">{files.map((f) => <a className="file-chip" key={f.name} href={`/api/attachments/${encodeURIComponent(f.name)}`} target="_blank" rel="noreferrer" title={`Open ${f.original}`}><FileText size={15}/><b>{f.original}</b><small>{fileSize(f.size)}</small></a>)}</div>;
}

/** Pictures already sent with a question or follow-up. Click one to open it full size. Old SS0001-style ids have no file. */
export function SentPictures({ names }: { names?: string[] }) {
  const files = (names || []).filter((n) => n.includes('.'));
  if (!files.length) return null;
  return <div className="sent-pictures">{files.map((name) => <a key={name} href={`/api/screenshots/${encodeURIComponent(name)}`} target="_blank" rel="noreferrer" title="Open full size"><img src={`/api/screenshots/${encodeURIComponent(name)}`} alt="Attached screenshot" loading="lazy"/></a>)}</div>;
}
