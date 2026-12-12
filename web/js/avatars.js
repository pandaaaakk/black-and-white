// 黑与白：12 个极简黑白几何头像
const K = "#1d1d1f";
const W = "#ffffff";
const G = "#e8e8ed";

const shapes = [
    `<rect width="40" height="40" fill="${W}"/><circle cx="20" cy="20" r="6" fill="${K}"/>`,
    `<rect width="40" height="40" fill="${K}"/><circle cx="20" cy="20" r="9" fill="none" stroke="${W}" stroke-width="3"/>`,
    `<rect width="40" height="40" fill="${W}"/><rect width="20" height="40" fill="${K}"/>`,
    `<rect width="40" height="40" fill="${W}"/><path d="M20 10 31 29H9z" fill="${K}"/>`,
    `<rect width="40" height="40" fill="${K}"/><path d="M20 9 31 20 20 31 9 20z" fill="${W}"/>`,
    `<rect width="40" height="40" fill="${W}"/><path d="M6 13h28M6 20h28M6 27h28" stroke="${K}" stroke-width="3.2"/>`,
    `<rect width="40" height="40" fill="${W}"/><path d="M20 0a20 20 0 0 1 0 40 10 10 0 0 1 0-20 10 10 0 0 0 0-20z" fill="${K}"/><circle cx="20" cy="10" r="3" fill="${K}"/><circle cx="20" cy="30" r="3" fill="${W}"/>`,
    `<rect width="40" height="40" fill="${K}"/><path d="M24 9a11 11 0 1 0 7 19A9 9 0 1 1 24 9z" fill="${W}"/>`,
    `<rect width="40" height="40" fill="${W}"/><path d="M20 10v20M10 20h20" stroke="${K}" stroke-width="4" stroke-linecap="round"/>`,
    `<rect width="40" height="40" fill="${G}"/><g fill="${K}"><circle cx="14" cy="14" r="3.4"/><circle cx="26" cy="14" r="3.4"/><circle cx="14" cy="26" r="3.4"/><circle cx="26" cy="26" r="3.4"/></g>`,
    `<rect width="40" height="40" fill="${K}"/><path d="M7 22c4.3-6 8.7-6 13 0s8.7 6 13 0" fill="none" stroke="${W}" stroke-width="3" stroke-linecap="round"/>`,
    `<rect width="40" height="40" fill="${W}"/><g fill="none" stroke="${K}" stroke-width="2"><circle cx="20" cy="20" r="13"/><circle cx="20" cy="20" r="8"/><circle cx="20" cy="20" r="3"/></g>`,
];

export const AVATAR_COUNT = shapes.length;

export function avatar(index, size = 40, extra = "") {
    const shape = shapes[(index | 0) % shapes.length] || shapes[0];
    return `<svg class="avatar ${extra}" width="${size}" height="${size}" viewBox="0 0 40 40" aria-hidden="true">${shape}</svg>`;
}
