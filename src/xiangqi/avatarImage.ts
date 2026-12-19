import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

export const maxAvatarDataUrl = 24_000;

export async function pickAvatar(): Promise<string | null> {
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
  });
  if (picked.canceled || !picked.assets[0]) return null;
  const context = ImageManipulator.manipulate(picked.assets[0].uri, { maxWidth: 96, maxHeight: 96 });
  try {
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.75, base64: true });
      try {
        if (!saved.base64) throw Error('无法读取头像，请重新选择图片');
        const data = 'data:image/jpeg;base64,' + saved.base64;
        if (data.length > maxAvatarDataUrl) throw Error('头像文件过大，请换一张图片');
        return data;
      } finally {
        const temporary = new File(saved.uri);
        if (temporary.exists) temporary.delete();
      }
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}
