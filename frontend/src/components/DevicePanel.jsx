import React, { useState, useEffect, useRef } from 'react'

export default function DevicePanel({
  devices,
  myDeviceId,
  activeDeviceId,
  onTransfer,
  onClose,
  transferStatus = 'idle',
  retryTransfer,
}) {
  const [transferringId, setTransferringId] = useState(null)
  const [transferTargetName, setTransferTargetName] = useState('')
  const [statusAnnouncement, setStatusAnnouncement] = useState('')
  const prevActiveIdRef = useRef(activeDeviceId)
  const panelRef = useRef(null)
  const previousFocusRef = useRef(null)

  // Focus trap and focus restoration
  useEffect(() => {
    previousFocusRef.current = document.activeElement
    const timer = setTimeout(() => {
      if (!panelRef.current) return
      const focusableElements = panelRef.current.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      if (focusableElements.length > 0) {
        focusableElements[0].focus()
      }
    }, 0)

    return () => {
      clearTimeout(timer)
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus()
      }
    }
  }, [])

  // Close on Escape key and trap tab navigation
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose?.()
        return
      }

      if (e.key === 'Tab') {
        if (!panelRef.current) return
        const focusable = Array.from(panelRef.current.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ))
        if (focusable.length === 0) return

        const first = focusable[0]
        const last = focusable[focusable.length - 1]

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault()
            last.focus()
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // Track active device transitions to confirm transfer
  useEffect(() => {
    // Do NOT display "Playback transferred" or clear targetDeviceId while transferring
    if (transferStatus === 'transferring') {
      return
    }
    // Only show transferred message when confirmed (transferStatus === 'success')
    if (transferStatus === 'success') {
      const confirmedId = transferringId || activeDeviceId
      const activeDev = devices?.find(d => d.deviceId === confirmedId)
      setStatusAnnouncement(`Playback transferred to ${activeDev?.deviceName || transferTargetName || 'selected device'}`)
      setTransferringId(null)
      setTransferTargetName('')
      return
    }
    // When transferStatus === 'failed', keep targetDeviceId so the retry button is visible and actionable
    if (transferStatus === 'failed') {
      setStatusAnnouncement('Transfer failed. Please try again.')
      return
    }
  }, [transferStatus, activeDeviceId, transferringId, transferTargetName, devices])

  if (!devices) return null

  const handleTransferClick = (deviceId) => {
    const target = devices?.find(d => d.deviceId === deviceId)
    setTransferringId(deviceId)
    setTransferTargetName(target?.deviceName || '')
    setStatusAnnouncement(`Transferring playback to ${target?.deviceName || 'device'}...`)
    onTransfer?.(deviceId)
  }

  const handleRetryClick = (deviceId) => {
    const target = devices?.find(d => d.deviceId === deviceId)
    const targetName = target?.deviceName || transferTargetName || 'device'
    setTransferringId(deviceId)
    if (target?.deviceName) {
      setTransferTargetName(target.deviceName)
    }
    setStatusAnnouncement(`Retrying transfer to ${targetName}...`)
    if (retryTransfer) {
      retryTransfer()
    } else {
      onTransfer?.(deviceId)
    }
  }

  const isTargetInDevices = Boolean(
    transferringId && devices.some(d => d.deviceId === transferringId)
  )
  const showPanelFailureBanner = transferStatus === 'failed' && !isTargetInDevices

  return (
    <>
      <div className="device-panel-backdrop" onClick={onClose} data-testid="device-backdrop" />
      <div
        ref={panelRef}
        className="device-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-panel-title"
        data-testid="device-panel"
      >
        <div className="sr-only" aria-live="polite">
          {statusAnnouncement}
        </div>
        <div className="device-panel-header">
          <div className="device-panel-title" id="device-panel-title">
            <DevicesIcon />
            <span>Connect to a device</span>
          </div>
          <button
            className="btn-icon device-panel-close"
            onClick={onClose}
            title="Close"
            aria-label="Close device panel"
            data-testid="device-close-btn"
          >
            <CloseIcon />
          </button>
        </div>
        {showPanelFailureBanner && (
          <div className="device-panel-error-banner" role="alert" data-testid="device-transfer-error-banner">
            <span className="device-panel-error-text">Transfer failed. Please try again.</span>
            <button
              type="button"
              className="device-transfer-btn device-transfer-btn-failed"
              onClick={() => handleRetryClick(transferringId)}
              data-testid="device-transfer-retry-btn"
            >
              Retry
            </button>
          </div>
        )}
        <div className="device-panel-list">
          {devices.length === 0 ? (
            <div className="device-panel-empty">No other devices found</div>
          ) : (
            devices.map(device => {
              const isMe = device.deviceId === myDeviceId
              const isThisDeviceTransferring = transferringId === device.deviceId && transferStatus !== 'failed' && transferStatus !== 'success'
              const isThisDeviceFailed = transferringId === device.deviceId && transferStatus === 'failed'
              const isActive = device.deviceId === activeDeviceId && !isThisDeviceTransferring

              let statusText = 'Connected'
              if (isMe && isActive) {
                statusText = 'Active · Playing on this device'
              } else if (!isMe && isActive) {
                statusText = `Active · Playing on ${device.deviceName}`
              } else if (isMe && !isActive) {
                statusText = 'This device · Inactive'
              } else {
                statusText = 'Connected'
              }

              return (
                <div
                  key={device.deviceId}
                  className={`device-item ${isActive ? 'device-item-active' : ''}`}
                  data-testid={`device-item-${device.deviceId}`}
                >
                  <div className="device-item-icon">
                    <DeviceTypeIcon type={device.deviceType} />
                  </div>
                  <div className="device-item-info">
                    <div className="device-item-name-row">
                      <span className="device-item-name" title={device.deviceName}>
                        {device.deviceName}
                      </span>
                      {isMe && <span className="device-badge">THIS DEVICE</span>}
                    </div>
                    <div className="device-item-status">
                      <span className={`device-dot ${isActive ? 'device-dot-active' : ''}`} />
                      {statusText}
                    </div>
                  </div>
                  {!isActive && (
                    isThisDeviceTransferring ? (
                      <button
                        className="device-transfer-btn device-transfer-btn-transferring"
                        disabled
                        aria-busy="true"
                        data-testid={`transfer-btn-${device.deviceId}`}
                      >
                        Transferring...
                      </button>
                    ) : isThisDeviceFailed ? (
                      <button
                        className="device-transfer-btn device-transfer-btn-failed"
                        onClick={() => handleRetryClick(device.deviceId)}
                        data-testid={`transfer-btn-${device.deviceId}`}
                      >
                        Retry
                      </button>
                    ) : (
                      <button
                        className="device-transfer-btn"
                        onClick={() => handleTransferClick(device.deviceId)}
                        data-testid={`transfer-btn-${device.deviceId}`}
                      >
                        SWITCH HERE
                      </button>
                    )
                  )}
                </div>
              )
            })
          )}
        </div>
        <div className="device-panel-footer">Devices sharing the same account are listed above.</div>
      </div>
    </>
  )
}

function DeviceTypeIcon({ type }) {
  if (type === 'mobile') return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
      <path d="M17 1.01 7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM17 19H7V5h10v14z"/>
    </svg>
  );
  if (type === 'tablet') return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
      <path d="M21 4H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-2 14H5V6h14v12z"/>
    </svg>
  );
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
      <path d="M21 2H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7l-2 3v1h8v-1l-2-3h7c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 12H3V4h18v10z"/>
    </svg>
  );
}

function DevicesIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
      <path d="M4 6h18V4H4c-1.1 0-2 .9-2 2v11H0v3h14v-3H4V6zm19 2h-6c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h6c.55 0 1-.45 1-1V9c0-.55-.45-1-1-1zm-1 9h-4v-7h4v7z"/>
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
      <path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
    </svg>
  );
}