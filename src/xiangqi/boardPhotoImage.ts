import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { AlphaType, ColorType, Skia } from '@shopify/react-native-skia';

// Normalize camera orientation and downsample at decode time before reading pixels.
export async function readBoardPhoto(uri: string) {
  const context = ImageManipulator.manipulate(uri, { maxWidth: 900, maxHeight: 900 });
  try {
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({format: SaveFormat.JPEG, compress: 0.92, base64: true});
      try {
        if (!saved.base64) throw Error('无法读取照片，请重新拍摄或选择图片');
        const encoded = Skia.Data.fromBase64(saved.base64);
        try {
          const bitmap = Skia.Image.MakeImageFromEncoded(encoded);
          if (!bitmap) throw Error('无法解码照片，请选择其他图片');
          try {
            const width = bitmap.width(), height = bitmap.height();
            const data = bitmap.readPixels(0, 0, {width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul});
            if (!(data instanceof Uint8Array)) throw Error('无法读取棋盘像素');
            return {uri: 'data:image/jpeg;base64,' + saved.base64, width, height, data};
          } finally { bitmap.dispose(); }
        } finally { encoded.dispose(); }
      } finally {
        // saveAsync created a new cache file; the picker-owned original stays with the picker.
        const temporary = new File(saved.uri);
        if (temporary.exists) temporary.delete();
      }
    } finally { image.release(); }
  } finally { context.release(); }
}
