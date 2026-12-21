import type { Side } from '../../modules/jieqi-engine/rules';

const backs = {
  red: {
    light: require('../../assets/jieqi/red-back.png'),
    selected: require('../../assets/jieqi/red-back-selected.png'),
    dark: require('../../assets/jieqi/red-back-dark.png'),
  },
  black: {
    light: require('../../assets/jieqi/black-back.png'),
    selected: require('../../assets/jieqi/black-back-selected.png'),
    dark: require('../../assets/jieqi/black-back-dark.png'),
  },
};

export function getBackImage(side: Side, dark: boolean, selected = false) {
  return backs[side][dark ? 'dark' : selected ? 'selected' : 'light'];
}
