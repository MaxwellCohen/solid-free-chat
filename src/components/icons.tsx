import { For } from 'solid-js'
import { Dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'

import checkCircle2 from 'lucide/dist/esm/icons/circle-check.mjs'
import check from 'lucide/dist/esm/icons/check.mjs'
import chevronDown from 'lucide/dist/esm/icons/chevron-down.mjs'
import chevronLeft from 'lucide/dist/esm/icons/chevron-left.mjs'
import chevronRight from 'lucide/dist/esm/icons/chevron-right.mjs'
import circleAlert from 'lucide/dist/esm/icons/circle-alert.mjs'
import copy from 'lucide/dist/esm/icons/copy.mjs'
import download from 'lucide/dist/esm/icons/download.mjs'
import fileText from 'lucide/dist/esm/icons/file-text.mjs'
import folderInput from 'lucide/dist/esm/icons/folder-input.mjs'
import gitBranch from 'lucide/dist/esm/icons/git-branch.mjs'
import image from 'lucide/dist/esm/icons/image.mjs'
import keyRound from 'lucide/dist/esm/icons/key-round.mjs'
import keyboard from 'lucide/dist/esm/icons/keyboard.mjs'
import listTree from 'lucide/dist/esm/icons/list-tree.mjs'
import loaderCircle from 'lucide/dist/esm/icons/loader-circle.mjs'
import monitor from 'lucide/dist/esm/icons/monitor.mjs'
import mic from 'lucide/dist/esm/icons/mic.mjs'
import moon from 'lucide/dist/esm/icons/moon.mjs'
import panelLeftClose from 'lucide/dist/esm/icons/panel-left-close.mjs'
import panelLeft from 'lucide/dist/esm/icons/panel-left.mjs'
import pencil from 'lucide/dist/esm/icons/pencil.mjs'
import pin from 'lucide/dist/esm/icons/pin.mjs'
import printer from 'lucide/dist/esm/icons/printer.mjs'
import quote from 'lucide/dist/esm/icons/quote.mjs'
import play from 'lucide/dist/esm/icons/play.mjs'
import tag from 'lucide/dist/esm/icons/tag.mjs'
import rotateCw from 'lucide/dist/esm/icons/rotate-cw.mjs'
import trash from 'lucide/dist/esm/icons/trash.mjs'
import slidersHorizontal from 'lucide/dist/esm/icons/sliders-horizontal.mjs'
import share2 from 'lucide/dist/esm/icons/share-2.mjs'
import squarePen from 'lucide/dist/esm/icons/square-pen.mjs'
import star from 'lucide/dist/esm/icons/star.mjs'
import square from 'lucide/dist/esm/icons/square.mjs'
import sun from 'lucide/dist/esm/icons/sun.mjs'
import wrench from 'lucide/dist/esm/icons/wrench.mjs'
import volume2 from 'lucide/dist/esm/icons/volume-2.mjs'
import upload from 'lucide/dist/esm/icons/upload.mjs'
import x from 'lucide/dist/esm/icons/x.mjs'

type IconNode = ReadonlyArray<readonly [string, Record<string, string>]>

export type IconProps = {
  class?: JSX.SVGAttributes<SVGSVGElement>['class']
  strokeWidth?: number | string
  'aria-hidden'?: 'true' | 'false'
}

function createIcon(icon: IconNode) {
  return function Icon(props: IconProps) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width={props.strokeWidth ?? 2}
        stroke-linecap="round"
        stroke-linejoin="round"
        class={props.class}
        aria-hidden={props['aria-hidden']}
      >
        <For each={icon}>
          {([tag, attrs]) => <Dynamic component={tag} {...attrs} />}
        </For>
      </svg>
    )
  }
}

export const CheckCircle2 = createIcon(checkCircle2)
export const Check = createIcon(check)
export const ChevronDown = createIcon(chevronDown)
export const ChevronLeft = createIcon(chevronLeft)
export const ChevronRight = createIcon(chevronRight)
export const CircleAlert = createIcon(circleAlert)
export const Computer = createIcon(monitor)
export const Copy = createIcon(copy)
export const Download = createIcon(download)
export const FileText = createIcon(fileText)
export const FolderInput = createIcon(folderInput)
export const GitBranch = createIcon(gitBranch)
export const Image = createIcon(image)
export const KeyRound = createIcon(keyRound)
export const Keyboard = createIcon(keyboard)
export const ListTree = createIcon(listTree)
export const LoaderCircle = createIcon(loaderCircle)
export const Mic = createIcon(mic)
export const Moon = createIcon(moon)
export const PanelLeft = createIcon(panelLeft)
export const PanelLeftClose = createIcon(panelLeftClose)
export const Pencil = createIcon(pencil)
export const Pin = createIcon(pin)
export const Play = createIcon(play)
export const Printer = createIcon(printer)
export const Quote = createIcon(quote)
export const Tag = createIcon(tag)
export const RotateCw = createIcon(rotateCw)
export const Trash = createIcon(trash)
export const SlidersHorizontal = createIcon(slidersHorizontal)
export const Share2 = createIcon(share2)
export const SquarePen = createIcon(squarePen)
export const Square = createIcon(square)
export const Star = createIcon(star)
export const Sun = createIcon(sun)
export const Volume2 = createIcon(volume2)
export const Wrench = createIcon(wrench)
export const Upload = createIcon(upload)
export const X = createIcon(x)
