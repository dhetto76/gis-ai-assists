import { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { api } from './api';

/** Pictures a person pastes (Ctrl+V), drops or picks before sending a request or follow-up. */
export const MAX_PICTURES = 6;
const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
type Picture = { file: File; url: string };

const readAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error(`Could not read ${file.name || 'the picture'}.`)); reader.readAsDataURL(file);
});

export function usePictures() {
  const [pictures, setPictures] = useState<Picture[]>([]); const [problem, setProblem] = useState('');
  const latest = useRef(pictures); latest.current = pictures;
  useEffect(() => () => latest.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = useCallback((files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/')); if (!images.length) return false;
    const notes: string[] = []; const accepted: Picture[] = [];
    for (const file of images) {
      if (!TYPES.includes(file.type)) { notes.push(`${file.name || 'A picture'} is not PNG, JPEG, GIF or WebP.`); continue; }
      if (file.size > MAX_BYTES) { notes.push(`${file.name || 'A picture'} is larger than 8 MB.`); continue; }
      accepted.push({ file, url: URL.createObjectURL(file) });
    }
    setPictures((current) => {
      const room = Math.max(0, MAX_PICTURES - current.length);
      if (accepted.length > room) { notes.push(`${MAX_PICTURES} pictures at most.`); accepted.slice(room).forEach((p) => URL.revokeObjectURL(p.url)); }
      return [...current, ...accepted.slice(0, room)];
    });
    setProblem(notes.join(' ')); return true;
  }, []);
  const remove = (index: number) => setPictures((current) => { URL.revokeObjectURL(current[index]?.url); return current.filter((_, i) => i !== index); });
  const clear = () => { pictures.forEach((p) => URL.revokeObjectURL(p.url)); setPictures([]); setProblem(''); };
  /** Uploads every picture and returns their names, in order. */
  const upload = async () => { const names: string[] = []; for (const p of pictures) names.push((await api.uploadScreenshot(await readAsDataUrl(p.file))).name); return names; };

  /** Put on a textarea: Ctrl+V of a screenshot attaches it; pasted text works as usual. */
  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f): f is File => !!f);
    if (files.length && add(files)) e.preventDefault();
  };
  const onDrop = (e: React.DragEvent) => { const files = [...e.dataTransfer.files]; if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); add(files); } };
  const onDragOver = (e: React.DragEvent) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) e.preventDefault(); };
  return { pictures, problem, add, remove, clear, upload, onPaste, onDrop, onDragOver };
}

/** The "attach a picture" button: opens the file picker. */
export function AttachButton({ onFiles, disabled, full }: { onFiles: (files: File[]) => void; disabled?: boolean; full?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="attach" disabled={disabled || full} title={full ? `${MAX_PICTURES} pictures at most` : 'Attach a picture (or paste one with Ctrl+V)'} onClick={() => input.current?.click()}><ImagePlus size={16}/></button>
    <input ref={input} type="file" accept={TYPES.join(',')} multiple hidden onChange={(e) => { onFiles([...(e.target.files || [])]); e.target.value = ''; }}/>
  </>;
}

/** Thumbnails of pictures waiting to be sent, each with a remove button. */
export function PictureTray({ pictures, onRemove, disabled }: { pictures: Picture[]; onRemove: (index: number) => void; disabled?: boolean }) {
  if (!pictures.length) return null;
  return <div className="picture-tray">{pictures.map((p, i) => <figure key={p.url}><img src={p.url} alt={`Picture ${i + 1} to send`}/><button type="button" disabled={disabled} title="Remove" onClick={() => onRemove(i)}><X size={12}/></button></figure>)}
    <small>Pictures are shared as they are. Crop out passwords and personal data.</small></div>;
}

/** Pictures already sent with a question or follow-up. Click one to open it full size. Old SS0001-style ids have no file. */
export function SentPictures({ names }: { names?: string[] }) {
  const files = (names || []).filter((n) => n.includes('.'));
  if (!files.length) return null;
  return <div className="sent-pictures">{files.map((name) => <a key={name} href={`/api/screenshots/${encodeURIComponent(name)}`} target="_blank" rel="noreferrer" title="Open full size"><img src={`/api/screenshots/${encodeURIComponent(name)}`} alt="Attached screenshot" loading="lazy"/></a>)}</div>;
}
