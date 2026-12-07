// The shapes that cross between the core, the engine model and the views.
// Every name is the Mac app's own (Models.swift, Engine.swift, Previews.swift), so ported code reads the same.
//
// Rules for turning Swift into these:
//   UUID            string, upper-case, as Swift prints it
//   Date            number, milliseconds since 1970
//   URL of a file   string, the native path ("C:\\Users\\me\\x.html" on Windows). Use baseName/dirName/extension from lib.js.
//   URL of a page   string, the address
//   Data (picture)  string, a data: URL
//   enum with payloads   an object with a `kind` (or `type`) field naming the case, payloads as plain fields
//   optional        null when absent (never undefined in anything that crosses the bridge)

/**
 * @typedef {"claude"|"codex"} Suite
 * @typedef {"chat"|"code"|"web"|"overview"} BoxTab
 * @typedef {"chat"|"code"} EngineMode
 *
 * BoxProfile, as the interface sees it. PIN salt and hash never leave the core.
 * A hidden box that is locked is never sent at all.
 * @typedef {Object} Box
 * @property {string} id
 * @property {string} name
 * @property {string} colorHex            six hex digits, no "#", e.g. "4C8DFF"
 * @property {Suite} kind
 * @property {string} slug
 * @property {string} command             "gbox-<slug>"
 * @property {number} createdAt
 * @property {boolean} hasPIN
 * @property {boolean} isHidden
 * @property {boolean} usesTouchID        on Windows: Windows Hello
 * @property {boolean} locked             store.isLocked(box)
 * @property {string|null} glyph          "sf:<symbol>" or up to two characters
 * @property {boolean} webPictures
 * @property {string|null} pinnedOrg
 * @property {string|null} pinnedAccount
 *
 * @typedef {Object} AuditItem
 * @property {string} id
 * @property {string} title
 * @property {string} detail
 * @property {"pass"|"warn"|"fail"} state
 *
 * @typedef {Object} BoxSnapshot
 * @property {string|null} accountUUID
 * @property {boolean} signedIn
 * @property {boolean} everLaunched
 * @property {{fiveHour:number|null, weekly:number|null, asOf:number}|null} usage
 *
 * @typedef {Object} ChatState            ChatEngine.swift, the web tab's sign-in as last seen
 * @typedef {Object} EngineState
 * @property {string|null} codeFolder
 * @property {string[]|null} recentFolders
 * @property {boolean|null} signedIn
 * @property {string|null} account
 *
 * Everything BoxStore publishes, sent whole by the core after every change (event "store", call "store.get").
 * Maps are keyed by box id and only ever mention boxes that are in `boxes`.
 * @typedef {Object} StoreState
 * @property {Box[]} boxes                         store.visibleBoxes
 * @property {string|null} selection
 * @property {Object<string,BoxTab>} tabs
 * @property {boolean} anyUnlocked                 !store.unlocked.isEmpty
 * @property {number|null} lockoutUntil
 * @property {string|null} pendingOpen
 * @property {Object<string,boolean>} running      the box's desktop app is open
 * @property {string[]} launching
 * @property {{pid:number,label:string,suite:Suite}[]} foreign
 * @property {Object<string,BoxSnapshot>} snapshots
 * @property {Object<string,number>} sizes         bytes
 * @property {Object<string,{desktopMCP:string[],codeMCP:string[]}>} extras
 * @property {Object<string,AuditItem[]>} audits   store.audit(for:)
 * @property {Object<string,ChatState>} chatStates
 * @property {Object<string,EngineState>} engineStates
 * @property {Object<string,boolean>} signedIn     store.isSignedIn(box)
 * @property {string[]} freshlySignedIn
 * @property {Object<string,boolean>} accountChanged
 * @property {Object<string,boolean>} sharesRegular   store.sharesAccountWithRegularClaude(box)
 * @property {Object<string,boolean>} canImport
 * @property {boolean} claudeApp                   the Claude desktop app is installed
 * @property {boolean} codexApp                    the ChatGPT desktop app is installed
 * @property {boolean} pathInstalled
 * @property {boolean} touchIDAvailable            on Windows: Windows Hello is set up
 * @property {string} platform                     "windows" | "macos"
 * @property {string} version
 * @property {string} home                         the user's home folder
 * @property {string} root                         where GBox keeps its boxes
 */

/**
 * @typedef {Object} ToolCall
 * @property {string} name
 * @property {string} title
 * @property {string} summary
 * @property {string} input
 * @property {string|null} result
 * @property {boolean} isError
 * @property {boolean} running
 * @property {boolean} isMCP
 * @property {string|null} path
 * @property {string|null} removed
 * @property {string|null} added
 * @property {string[]} pictures          files in the box's temp space
 *
 * @typedef {{path:string|null, caption:string, running:boolean, problem:string|null}} PictureRef
 * @typedef {{id:string, name:string, thumbnail:string|null}} MediaRef
 *
 * EngineItem. `kind` names the Swift case; the payload sits in the field of the same meaning:
 *   user, assistant, thinking   text
 *   notice                      text, isError
 *   tool                        tool
 *   media                       media
 *   picture                     picture
 * @typedef {Object} EngineItem
 * @property {string} id
 * @property {"user"|"assistant"|"thinking"|"tool"|"notice"|"media"|"picture"} kind
 * @property {string} [text]
 * @property {boolean} [isError]
 * @property {ToolCall} [tool]
 * @property {MediaRef[]} [media]
 * @property {PictureRef} [picture]
 *
 * @typedef {{name:string, detail:string, hint:string}} SlashCommand
 *
 * @typedef {Object} Attachment
 * @property {string} id
 * @property {string} name
 * @property {string|null} path           Swift: url
 * @property {string|null} imageData      base64, no data: prefix
 * @property {string|null} mediaType
 * @property {string|null} thumbnail      data: URL
 *
 * @typedef {{id:string, text:string, doing:string, status:"pending"|"in_progress"|"completed"}} TaskStep
 * @typedef {{label:string, percent:number, resets:number|null}} UsageLimit
 *
 * @typedef {Object} PermissionAsk
 * @property {string} id
 * @property {string} toolName
 * @property {string} title
 * @property {string} detail
 * @property {Object} input
 * @property {Array} suggestions
 * @property {{id:number, text:string, header:string, options:{label:string, detail:string}[], multi:boolean, key:string|null}[]} questions
 * @property {string|null} headline
 *
 * @typedef {{name:string, status:string}} MCPServer
 * @typedef {{value:string, name:string, resolved:string|null, detail:string, efforts:string[], standardEffort:string|null}} ModelChoice
 * @typedef {{id:string, title:string, date:number, file:string, folder:string|null, imported:boolean}} SessionSummary
 *
 * PreviewTarget. `type` names the Swift case.
 *   file     path
 *   page     url           a page served from this computer
 *   remote   url, known    a picture on the web
 * @typedef {{type:"file", path:string} | {type:"page", url:string} | {type:"remote", url:string, known:boolean}} PreviewTarget
 *
 * EngineAuth.State
 * @typedef {{kind:"checking"} | {kind:"noEngine"} | {kind:"signedOut"} | {kind:"signingIn"} | {kind:"signedIn", name:string|null}} AuthState
 */
export {};
