export const maxAvatarDataUrl = 24_000;

export async function readAvatarFile(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type))
    throw Error('请选择 JPG、PNG、WebP 或 GIF 图片');
  if (file.size > 10 * 1024 * 1024) throw Error('图片过大，请选择 10MB 以内的图片');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new window.Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(Error('无法读取图片，请选择其他图片'));
      element.src = objectUrl;
    });
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw Error('无法处理头像图片');
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
    const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, size, size);
    context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
    let quality = 0.8;
    let data = canvas.toDataURL('image/jpeg', quality);
    while (data.length > maxAvatarDataUrl && quality > 0.35) {
      quality -= 0.1;
      data = canvas.toDataURL('image/jpeg', quality);
    }
    if (data.length > maxAvatarDataUrl) throw Error('头像文件过大，请换一张图片');
    return data;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function pickAvatar(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/gif';
    input.style.display = 'none';
    let finished = false;
    const cleanup = () => {
      window.removeEventListener('focus', onFocus);
      input.remove();
    };
    const finish = (value: string | null) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(value);
    };
    const onFocus = () => {
      window.setTimeout(() => {
        if (!finished && !input.files?.length) finish(null);
      }, 300);
    };
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      try {
        const data = await readAvatarFile(file);
        if (finished) return;
        finished = true;
        cleanup();
        resolve(data);
      } catch (error) {
        if (finished) return;
        finished = true;
        cleanup();
        reject(error);
      }
    };
    input.oncancel = () => finish(null);
    window.addEventListener('focus', onFocus, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}
