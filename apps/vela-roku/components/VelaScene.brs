sub init()
    m.top.backgroundColor = "0x090b0eff"
    m.top.backgroundUri = ""
    m.browse = m.top.findNode("browse")
    m.video = m.top.findNode("video")
    m.overlay = m.top.findNode("overlay")
    m.startRetryTimer = m.top.findNode("startRetryTimer")
    m.startRetryTimer.observeField("fire", "retryPlayerStart")
    m.clock = m.top.findNode("clock")
    m.clock.observeField("fire", "tick")
    m.clock.control = "start"
    m.video.observeField("state", "videoStateChanged")
    m.video.observeField("position", "captionPosition")
    m.caption = m.top.findNode("caption")
    m.caption.font.size = 44
    m.registry = CreateObject("roRegistrySection", "Vela")
    id = m.registry.Read("device")
    if id = ""
        id = newKey()
        m.registry.Write("device", id)
        m.registry.Flush()
    end if
    m.device = { id: id, name: "Vela on Roku", platform: "roku", appVersion: "0.1.0" }
    m.origin = m.registry.Read("origin")
    m.tokens = ParseJson(m.registry.Read("session"))
    m.refreshKey = m.registry.Read("refreshKey")
    if m.refreshKey = "" then m.refreshKey = newKey()
    m.muted = m.registry.Read("muted") = "true"
    m.stack = []
    m.top.setFocus(true)
    if m.tokens <> invalid and m.origin <> ""
        home(false)
    else
        signIn("")
    end if
end sub

sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
    if m.task <> invalid then return
    args = { origin: m.origin, device: m.device, path: path, body: body }
    if body <> invalid and body.idempotencyKey = invalid then body.idempotencyKey = newKey()
    if authenticated and m.tokens <> invalid
        args.token = m.tokens.accessToken
        args.refresh = m.tokens.refreshToken
        args.refreshKey = m.refreshKey
    end if
    m.callback = callback
    m.task = CreateObject("roSGNode", "EtherTask")
    m.task.request = args
    m.task.observeField("response", "received")
    m.task.control = "run"
end sub

sub received(event as object)
    result = event.GetData()
    m.task = invalid
    if result.tokens <> invalid
        m.refreshKey = result.refreshKey
        saveSession(result.tokens)
    else if result.retryRefresh = true
        m.refreshKey = newKey()
        saveSession(m.tokens)
    end if
    if (result.code = 401 or result.code = 403) and result.data <> invalid and result.data.error <> invalid
        if result.data.error.code = "invalid_refresh"
            if m.playing <> invalid then hidePlayer()
            clearSession()
            signIn("Your session has expired. Sign in again.")
            return
        end if
    end if
    callback = m.callback
    if callback = "home"
        homeResult(result)
    else if callback = "catalogue"
        catalogueResult(result)
    else if callback = "detail"
        detailResult(result)
    else if callback = "grant" or callback = "poll" or callback = "password"
        authResult(callback, result)
    else if callback = "plan" or callback = "command" or callback = "observation" or callback = "stop" or Left(callback, 4) = "next"
        playerResult(callback, result)
    else if callback = "signout"
        clearSession()
        signIn("")
    end if
end sub

function success(result as object) as boolean
    return result.code >= 200 and result.code < 300 and result.data <> invalid
end function

sub saveSession(tokens as object)
    m.tokens = tokens
    m.registry.Write("origin", m.origin)
    m.registry.Write("session", FormatJson(tokens))
    m.registry.Write("refreshKey", m.refreshKey)
    m.registry.Flush()
end sub

sub clearSession()
    m.tokens = invalid
    m.registry.Delete("session")
    m.registry.Delete("refreshKey")
    m.registry.Flush()
    m.stack = []
end sub

sub signIn(message as string)
    m.grant = invalid
    m.username = ""
    m.stack = []
    actions = [action("Server address", "origin"), action("Pair with a code", "pair"), action("Sign in with password", "user")]
    address = m.origin
    if address = "" then address = "Enter your Ether server address to get started."
    showPage("Connect to Ether", address, [shelf("", actions, false)], message)
end sub

sub authResult(callback as string, result as object)
    if not success(result)
        if callback = "poll" and result.code <= 0 then return
        if callback = "grant"
            signIn("Code pairing is unavailable. Check the address or try password sign-in.")
        else
            signIn("Sign-in could not be completed. Check the server and try again.")
        end if
        return
    end if
    data = result.data
    if callback = "grant"
        if data.deviceCode = invalid or data.verificationUrl = invalid or data.userCode = invalid
            signIn("Ether returned an incomplete pairing code.")
            return
        end if
        m.grant = data
        schedulePoll()
        showPage("Pair with Ether", "Open " + data.verificationUrl + Chr(10) + "Sign in and enter code " + data.userCode, [shelf("", [action("Cancel", "cancel")], false)], "Waiting for approval…")
    else if callback = "password" or data.status = "approved"
        tokens = data
        if callback = "poll" then tokens = data.tokens
        if tokens = invalid or tokens.accessToken = invalid or tokens.refreshToken = invalid
            signIn("Ether returned an incomplete session.")
            return
        end if
        m.grant = invalid
        m.refreshKey = newKey()
        saveSession(tokens)
        home(false)
    else if data.status <> "pending"
        signIn("Pairing expired or was declined. Request another code.")
    end if
end sub

sub schedulePoll()
    now = CreateObject("roDateTime")
    m.pollAt = now.AsSeconds() + numberOr(m.grant.pollIntervalSeconds, 5)
end sub

sub tick()
    if m.grant <> invalid and m.task = invalid
        now = CreateObject("roDateTime")
        expires = CreateObject("roDateTime")
        expires.FromISO8601String(m.grant.expiresAt)
        if now.AsSeconds() >= expires.AsSeconds()
            signIn("Pairing expired. Request another code.")
        else if now.AsSeconds() >= m.pollAt
            schedulePoll()
            request("/auth/device/poll", { device: m.device, deviceCode: m.grant.deviceCode }, "poll", false)
        end if
    end if
    playerTick()
end sub

sub keyboard(title as string, text as string, purpose as string)
    dialog = CreateObject("roSGNode", "KeyboardDialog")
    dialog.title = title
    dialog.text = text
    dialog.buttons = ["Done", "Cancel"]
    dialog.keyboard.textEditBox.secureMode = purpose = "password"
    dialog.observeField("buttonSelected", "keyboardSelected")
    dialog.observeField("wasClosed", "keyboardClosed")
    m.keyboardPurpose = purpose
    m.top.dialog = dialog
end sub

sub keyboardClosed()
    dialog = m.top.dialog
    if dialog = invalid or dialog.wasClosed = true then m.top.setFocus(true)
end sub

sub keyboardSelected(event as object)
    dialog = m.top.dialog
    if dialog = invalid then return
    value = dialog.text
    purpose = m.keyboardPurpose
    accepted = event.GetData() = 0
    if accepted and purpose = "user" and value.Trim() <> ""
        dialog.unobserveField("wasClosed")
        dialog.unobserveField("buttonSelected")
    end if
    dialog.close = true
    if not accepted then return
    if purpose = "origin"
        origin = serverOrigin(value)
        if origin = ""
            signIn("Enter an http:// or https:// server address, including its port if needed.")
        else
            m.origin = origin
            signIn("")
        end if
    else if purpose = "user" and value.Trim() <> ""
        m.username = value.Trim()
        keyboard("Password", "", "password")
    else if purpose = "password"
        request("/auth/sign-in", { username: m.username, password: value, device: m.device }, "password", false)
        m.username = ""
        setStatus("Signing in…")
    else if purpose = "search" and value.Trim() <> ""
        browseRequest("Search", "/search", { query: value.Trim(), mode: "fast", generation: 1, limit: 48 })
    end if
end sub
