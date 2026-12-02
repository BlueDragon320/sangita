/**
 * Shared CSV, JSON, and SVG->PNG export utilities for Sangita charts & analytics.
 */

function escapeCsvCell(value) {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

/**
 * Downloads an array of row objects as a UTF-8 CSV file.
 */
export function exportCsv(filename, rows = [], columns = null) {
  if (!Array.isArray(rows) || rows.length === 0) return false
  const cols = columns || Object.keys(rows[0]).map(k => ({ key: k, label: k }))
  const header = cols.map(c => escapeCsvCell(c.label ?? c.key)).join(',')
  const body = rows.map(row =>
    cols.map(c => {
      const val = typeof c.accessor === 'function' ? c.accessor(row) : row?.[c.key]
      return escapeCsvCell(val)
    }).join(',')
  )
  const csvContent = [header, ...body].join('\n')
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  triggerBlobDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`)
  return true
}

/**
 * Downloads arbitrary data as a formatted JSON file.
 */
export function exportJson(filename, data) {
  const jsonContent = JSON.stringify(data, null, 2)
  const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8;' })
  triggerBlobDownload(blob, filename.endsWith('.json') ? filename : `${filename}.json`)
  return true
}

/**
 * Serializes the first <svg> inside containerEl to a PNG download.
 */
export function exportSvgToPng(containerEl, filename = 'chart.png') {
  if (!containerEl) return false
  const svg = containerEl.querySelector('svg')
  if (!svg) return false

  try {
    const cloned = svg.cloneNode(true)
    const rect = svg.getBoundingClientRect?.()
    const width = Math.max(rect?.width || 0, Number(svg.getAttribute('width')) || 800)
    const height = Math.max(rect?.height || 0, Number(svg.getAttribute('height')) || 320)
    cloned.setAttribute('width', String(width))
    cloned.setAttribute('height', String(height))

    const serialized = new XMLSerializer().serializeToString(cloned)
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(svgBlob)
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = width * 2
        canvas.height = height * 2
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.scale(2, 2)
          ctx.fillStyle = '#0f1115'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(img, 0, 0, width, height)
          canvas.toBlob((pngBlob) => {
            if (pngBlob) {
              triggerBlobDownload(pngBlob, filename.endsWith('.png') ? filename : `${filename}.png`)
            }
            URL.revokeObjectURL(url)
          }, 'image/png')
        } else {
          URL.revokeObjectURL(url)
        }
      } catch {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => URL.revokeObjectURL(url)
    img.src = url
    return true
  } catch {
    return false
  }
}

function triggerBlobDownload(blob, filename) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
