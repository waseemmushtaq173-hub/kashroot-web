/** A file name from a project name: letters, digits, dashes and underscores only. */
export function fileStem(name: string): string {
  const stem = name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60);
  return stem || 'kashforge-project';
}

/** Hand the person a file to save, made in the page: nothing is uploaded anywhere. */
export function downloadFile(filename: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Long enough for the download to start in every browser.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
