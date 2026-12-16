import arrowRight from 'lucide-static/icons/arrow-right.svg?raw'
import chevronLeft from 'lucide-static/icons/chevron-left.svg?raw'
import chevronRight from 'lucide-static/icons/chevron-right.svg?raw'
import check from 'lucide-static/icons/check.svg?raw'
import circleHelp from 'lucide-static/icons/circle-help.svg?raw'
import externalLink from 'lucide-static/icons/external-link.svg?raw'
import clock from 'lucide-static/icons/clock.svg?raw'
import grid from 'lucide-static/icons/grid-2x2.svg?raw'
import heart from 'lucide-static/icons/heart.svg?raw'
import logOut from 'lucide-static/icons/log-out.svg?raw'
import menu from 'lucide-static/icons/menu.svg?raw'
import packageIcon from 'lucide-static/icons/package.svg?raw'
import receiptText from 'lucide-static/icons/receipt-text.svg?raw'
import refreshCw from 'lucide-static/icons/refresh-cw.svg?raw'
import search from 'lucide-static/icons/search.svg?raw'
import shoppingCart from 'lucide-static/icons/shopping-cart.svg?raw'
import sparkles from 'lucide-static/icons/sparkles.svg?raw'
import tag from 'lucide-static/icons/tag.svg?raw'
import x from 'lucide-static/icons/x.svg?raw'

const icons = { arrowRight, chevronLeft, chevronRight, check, circleHelp, clock, externalLink, grid, heart, logOut, menu, package: packageIcon, receiptText, refreshCw, search, shoppingCart, sparkles, tag, x }

export function icon(name) {
  return `<span class="icon" aria-hidden="true">${icons[name]}</span>`
}
