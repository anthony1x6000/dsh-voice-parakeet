/**
 * Composer send gestures that must wait for an open take.
 *
 * Send, Queue and Steer belong to the DSH composer, so the plugin does not
 * re-implement them: it holds the gesture while the take finishes, then
 * replays it so the composer resolves it exactly as usual.
 */

/** Every localized `input.send*` label the composer renders on its primary button. */
export const SEND_LABELS = new Set([
  'Send message', 'Queue message', 'Steer message',
  'Enviar mensagem', 'Enviar mensaje', 'Envoyer le message', 'Nachricht senden',
  'Mensagem de fila', 'mensaje de cola', 'Warteschlangennachricht', 'Сообщение в очереди',
  'メッセージをキューに追加', '排队发送', 'Guider avec ce message', 'Mit Nachricht lenken',
  'Orientar com mensagem', 'Redirigir mensaje', 'Направить сообщение', '実行中の指示にメッセージを追加',
  'Отправить сообщение', 'メッセージを送信', '发送消息', '插话发送',
])

/**
 * @param {{ tagName?: string, getAttribute?: (name: string) => string | null } | undefined} element
 * @returns {boolean} whether the element is the composer's primary send button.
 */
export function isSendButton(element) {
  return element?.tagName === 'BUTTON' && SEND_LABELS.has(element.getAttribute('aria-label'))
}

/**
 * @param {{ key: string, shiftKey?: boolean, altKey?: boolean, isComposing?: boolean }} event
 * @returns {boolean} whether a keydown is a submit Enter (plain, Ctrl or Cmd).
 */
export function isSendEnter(event) {
  return event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.isComposing
}
