// Straight coordinates from the upper-left corner, with red at the bottom.
const centralVsScreen = '7747 1022 7967 7062 8979 8070 2625 6364'
const centralVsCannon = '7747 7242 7967 7062 8979 8070'
const pawnVsHorse = '2625 7062 1927 1022 7967 6364'
const elephantVsPawn = '2947 2324 7967 7062 6665 1022'
const horseVsPawn = '7967 2324 2625 7062 1927 1022'

// The normal JS book keeps its existing lines and first-matching order.
export const openingLines = [centralVsScreen, centralVsCannon, pawnVsHorse, elephantVsPawn, horseVsPawn]

const lines = [
    ['中炮对屏风马', centralVsScreen],
    ['顺炮', centralVsCannon],
    ['进兵对中炮', '2625 1242 7967 7062'],
    ['飞相对进卒', elephantVsPawn],
    ['飞相对起马', '2947 7062 7967 1022'],
    ['起马转双马', '7967 1022 1927 7062'],
    ['起马转中炮', '7967 7062 1747 1242'],
]

function mirror(code) {
    return `${8 - Number(code[0])}${code[1]}${8 - Number(code[2])}${code[3]}`
}

// Only the first two full moves were screened for self-play. Later positions
// get normal search even if a longer line exists in the ordinary JS book.
export const selfplayOpenings = lines.flatMap(([name, line]) => {
    const moves = line.split(' ').slice(0, 4)
    return [{ name, moves }, { name: name + '（镜像）', moves: moves.map(mirror) }]
})
