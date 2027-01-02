package app.ether.vela.list

import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

class VelaListView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private companion object {
    var returning: Return? = null
    val decoder = Executors.newSingleThreadExecutor()
  }

  private val onPick by EventDispatcher<Map<String, Any>>()
  private val onRowFocus by EventDispatcher<Map<String, Any>>()
  private val onRowMenu by EventDispatcher<Map<String, Any>>()
  private val onRowAction by EventDispatcher<Map<String, Any>>()
  private val onSide by EventDispatcher<Map<String, Any>>()
  internal var sideKeys = false
  internal var immediateFocus = false
  private val onClose by EventDispatcher<Map<String, Any>>()
  private val onWindow by EventDispatcher<Map<String, Any>>()
  private val density = resources.displayMetrics.density
  private val tv = (context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)
    ?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
  private var manager: LinearLayoutManager = LinearLayoutManager(context)
  private var appliedColumns = 1
  override val shouldUseAndroidLayout = true
  private val recycler: RecyclerView = object : RecyclerView(context) {
    override fun dispatchKeyEvent(event: KeyEvent?): Boolean = event != null && handleListKey(event) || super.dispatchKeyEvent(event)
    override fun onFocusChanged(focused: Boolean, direction: Int, previous: android.graphics.Rect?) {
      super.onFocusChanged(focused, direction, previous)
      if (focused && autoFocus) claimedFocus = true
      if (focused && cursor < 0) setCursor(initial())
      repaint(cursor)
      if (focused) reportFocus(rest = true)
    }
    override fun dispatchDraw(canvas: Canvas) {
      super.dispatchDraw(canvas)
      if (diagnostics && pendingKeys.isNotEmpty()) {
        val drawn = SystemClock.uptimeMillis()
        while (pendingKeys.isNotEmpty()) Log.i("VelaList", "Vela native list key ${pendingKeys.removeFirst()} drawn $drawn")
      }
    }
  }

  internal var palette = ListPalette(JSONObject())
    private set
  internal var selectedId = ""
  internal var initialFocus = ""
  internal var autoFocus = false
  internal var trap = false
  internal var columns = 1
  internal var active = true
  internal var still = false
  internal var fontScale = 1f
  internal var rtl = false
  internal var diagnostics = false
  internal var dismissible = false
  internal var observeFocus = false
  internal var observeWindow = false
  internal var hasRowMenu = false
  internal var bottomPadding = 0f
  private var rows = Rows(-1, emptyList(), emptyMap(), IntArray(0))
  private var overrides = emptyMap<Int, Row>()
  private var waitingPatch: RowPatch? = null
  private val requestedData = AtomicLong()
  private val requestedPatch = AtomicLong()
  private var patchGeneration = -1L
  private fun rowAt(index: Int) = overrides[index] ?: rows.values.getOrNull(index)
  private var appliedSelection = ""
  private var appliedPalette = palette
  private var appliedScale = fontScale
  private var appliedRTL = rtl
  private var cursor = -1
  private var claimedFocus = false
  private var selectDown = false
  private var pressedId: String? = null
  private var longPressed = false
  private var prior = WeakReference<View>(null)
  private var top = 0
  private val pendingKeys = ArrayDeque<Long>()
  private var lastFocus = -100L
  private var lastWindow = -100L
  private var previousWindow = Triple(-1, -1, -1)
  private val contextPress = Runnable {
    if (selectDown && hasRowMenu && recycler.hasFocus() && cursor >= 0) {
      longPressed = true
      emitRow(pressedId?.let { rows.indices[it] } ?: -1, menu = true)
    }
  }
  private val visible = Runnable { reportWindow() }
  private var frameStart = 0L
  private var lastFrame = 0L
  private var frames = 0
  private var worstFrame = 0L
  private val frame = object : Choreographer.FrameCallback {
    override fun doFrame(now: Long) {
      if (!diagnostics || !active || !isAttachedToWindow) return
      if (lastFrame != 0L) worstFrame = maxOf(worstFrame, now - lastFrame)
      if (frameStart == 0L) frameStart = now
      lastFrame = now
      frames++
      if (now - frameStart >= 1_000_000_000L) {
        Log.i("VelaList", "Vela native list frames $frames worst ${worstFrame / 1_000_000.0} ms")
        frames = 0
        worstFrame = 0
        frameStart = now
      }
      Choreographer.getInstance().postFrameCallback(this)
    }
  }
  private var measuring = false

  private inner class Holder(val row: DrawnRow) : RecyclerView.ViewHolder(row)
  private val listAdapter = object : RecyclerView.Adapter<Holder>() {
    override fun getItemCount() = rows.values.size
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
      val row = DrawnRow(this@VelaListView)
      val holder = Holder(row)
      row.activateAccessory = { action ->
        val at = holder.bindingAdapterPosition
        if (action == DrawnRow.Accessory.MENU) emitRow(at, menu = true)
        else fact(at)?.let { onRowAction(it + ("action" to action.wireName)) }
      }
      row.setOnClickListener { emitRow(holder.bindingAdapterPosition) }
      row.setOnLongClickListener {
        if (!hasRowMenu) false else {
          emitRow(holder.bindingAdapterPosition, menu = true)
          true
        }
      }
      return holder
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
      holder.row.bind(rowAt(position)!!, position == cursor && recycler.hasFocus())
    }

    override fun onViewAttachedToWindow(holder: Holder) = holder.row.loadImage()
    override fun onViewDetachedFromWindow(holder: Holder) = holder.row.clearImage()
    override fun onViewRecycled(holder: Holder) = holder.row.clearImage()
  }

  init {
    addView(recycler, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    recycler.layoutManager = manager
    recycler.adapter = listAdapter
    recycler.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
    recycler.itemAnimator = null
    recycler.setHasFixedSize(true)
    recycler.isNestedScrollingEnabled = true
    recycler.clipToPadding = false
    recycler.overScrollMode = View.OVER_SCROLL_NEVER
    recycler.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
        if (!observeWindow) return
        removeCallbacks(visible)
        val now = SystemClock.uptimeMillis()
        postDelayed(visible, (100 - (now - lastWindow)).coerceAtLeast(0))
      }
    })
  }

  internal fun px(points: Float) = density * points
  internal val rowHeight get() = px(palette.height * fontScale.coerceAtLeast(1f)).toInt().coerceAtLeast(1)
  internal fun isChosen(row: Row) = row.id == selectedId || row.checked

  internal fun receive(json: String) {
    // Use the view only when committing the decoded result on its UI thread.
    val target = WeakReference(this)
    val latest = requestedData
    val ticket = latest.incrementAndGet()
    decoder.execute {
      if (ticket != latest.get()) return@execute
      val result = runCatching {
        val data = JSONObject(json)
        val array = data.getJSONArray("rows")
        val items = ArrayList<Row>(array.length())
        val index = HashMap<String, Int>(array.length())
        val selectable = IntArray(array.length())
        var selectableCount = 0
        for (i in 0 until array.length()) {
          val value = array.getJSONObject(i)
          val row = parseRow(value)
          index[row.id] = i
          items.add(row)
          if (row.canSelect) selectable[selectableCount++] = i
        }
        Rows(data.getLong("generation"), items, index, selectable.copyOf(selectableCount))
      }.getOrNull() ?: return@execute
      android.os.Handler(android.os.Looper.getMainLooper()).post {
        if (ticket == latest.get()) target.get()?.applyRows(result)
      }
    }
  }

  private fun parseRow(value: JSONObject) = Row(
    value.getString("id"), value.getString("title"), value.optString("kind"), value.optString("detail"),
    value.optString("extra"), value.optString("leading"), value.optString("trailing"),
    value.optString("image"), value.optBoolean("checked"), value.optBoolean("marked"),
    value.optBoolean("disabled"), value.optJSONObject("icon")?.let { icon ->
      icon.optJSONArray("paths")?.let { paths -> RowIcon(List(paths.length()) { paths.getString(it) }, icon.optBoolean("stroke")) }
    }, value.optDouble("progress", -1.0).toFloat(), value.optString("label"),
    value.optString("testID"), value.optBoolean("warning"), value.optBoolean("pending"), value.optString("accessory"),
    value.optString("album"), value.optString("favoriteAction"),
    value.optJSONObject("status")?.let {
      val pill = it.optJSONObject("pill")
      val sign = it.getString("sign")
      val text = it.optString("text").ifEmpty { "$sign ${it.getString("label")}" }
      RowStatus(text, sign, it.optLong("fill").toInt(), it.optLong("ink").toInt(),
        pill?.optDouble("size", 9.0)?.toFloat() ?: 9f, pill?.optInt("weight", 750) ?: 750,
        pill?.optDouble("paddingX", 7.0)?.toFloat() ?: 7f, pill?.optDouble("paddingY", 2.0)?.toFloat() ?: 2f,
        pill?.optDouble("radius", 6.0)?.toFloat() ?: 6f, it.optDouble("minSize", 12.0).toFloat(),
        it.optDouble("tileFraction", 1.0 / 3).toFloat(), it.optDouble("inset", 3.0).toFloat())
    },
  )

  internal fun receivePatch(json: String) {
    val target = WeakReference(this)
    val latest = requestedPatch
    val ticket = latest.incrementAndGet()
    decoder.execute {
      if (ticket != latest.get()) return@execute
      val patch = runCatching {
        val raw = JSONObject(json)
        val list = raw.getJSONArray("updates")
        val updates = HashMap<Int, Row>(list.length())
        for (position in 0 until list.length()) {
          val update = list.getJSONObject(position)
          updates[update.getInt("index")] = parseRow(update.getJSONObject("row"))
        }
        RowPatch(raw.getLong("base"), raw.getLong("generation"), updates)
      }.getOrNull() ?: return@execute
      android.os.Handler(android.os.Looper.getMainLooper()).post {
        if (ticket == latest.get()) target.get()?.applyPatch(patch)
      }
    }
  }

  private fun applyPatch(patch: RowPatch) {
    if (patch.base > rows.generation) {
      if (patch.generation > (waitingPatch?.generation ?: -1L)) waitingPatch = patch
      return
    }
    if (patch.base != rows.generation || patch.generation <= patchGeneration) return
    patchGeneration = patch.generation
    val previous = overrides
    overrides = patch.updates.filter { (position, row) -> rows.values.getOrNull(position)?.id == row.id }
    for (position in previous.keys + overrides.keys) {
      if (previous[position] != overrides[position]) {
        val holder = recycler.findViewHolderForAdapterPosition(position) as? Holder
        val row = rowAt(position)
        if (holder != null && row != null) holder.row.bind(row, position == cursor && recycler.hasFocus())
        else listAdapter.notifyItemChanged(position)
      }
    }
  }

  private fun applyRows(next: Rows) {
    if (next.generation <= rows.generation) return
    val first = rows.generation < 0 || rows.values.isEmpty()
    val id = rows.values.getOrNull(cursor)?.id
    rows = next
    overrides = emptyMap()
    val patch = waitingPatch
    if (patch != null && patch.base <= rows.generation) {
      waitingPatch = null
      if (patch.base == rows.generation) {
        patchGeneration = patch.generation
        overrides = patch.updates.filter { (position, row) -> rows.values.getOrNull(position)?.id == row.id }
      }
    }
    cursor = id?.let { rows.indices[it] }?.takeIf { rows.values[it].canSelect } ?: initial()
    listAdapter.notifyDataSetChanged()
    if (first && initialFocus.isNotEmpty()) reveal(cursor)
    if (observeWindow) post(visible)
    takeFocus()
  }

  private fun initial(): Int = rows.indices[initialFocus]?.takeIf { rows.values[it].canSelect }
    ?: rows.next(-1, 1)

  internal fun setPalette(json: String) {
    runCatching { ListPalette(JSONObject(json)) }.onSuccess { if (it != palette) palette = it }
  }

  internal fun applyProps() {
    recycler.isFocusable = active && (tv || !recycler.isInTouchMode)
    if (appliedColumns != columns) {
      appliedColumns = columns
      manager = if (columns == 1) LinearLayoutManager(context) else GridLayoutManager(context, columns)
      recycler.layoutManager = manager
      reveal(cursor)
    }
    recycler.layoutDirection = if (rtl) LAYOUT_DIRECTION_RTL else LAYOUT_DIRECTION_LTR
    val bottom = px(bottomPadding).toInt()
    if (recycler.paddingBottom != bottom) recycler.setPadding(0, 0, 0, bottom)
    if (appliedPalette != palette || appliedScale != fontScale || appliedRTL != rtl) {
      appliedPalette = palette
      appliedScale = fontScale
      appliedRTL = rtl
      listAdapter.notifyDataSetChanged()
    }
    if (appliedSelection != selectedId) {
      repaint(rows.indices[appliedSelection] ?: -1)
      repaint(rows.indices[selectedId] ?: -1)
      appliedSelection = selectedId
    }
    val wantsFrames = diagnostics && active && isAttachedToWindow
    if (wantsFrames != measuring) {
      measuring = wantsFrames
      lastFrame = 0
      frameStart = 0
      frames = 0
      worstFrame = 0
      val choreographer = Choreographer.getInstance()
      if (wantsFrames) choreographer.postFrameCallback(frame) else choreographer.removeFrameCallback(frame)
    }
    if (!active) {
      if (recycler.hasFocus() || claimedFocus) giveFocusBack()
      claimedFocus = false
    }
    takeFocus()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    applyProps()
  }

  override fun onDetachedFromWindow() {
    val restore = recycler.hasFocus() || claimedFocus && rootView.findFocus() == null
    removeCallbacks(visible)
    removeCallbacks(contextPress)
    selectDown = false
    Choreographer.getInstance().removeFrameCallback(frame)
    measuring = false
    if (restore) {
      returning = Return(prior, rootView).also { rootView.post(it) }
      prior = WeakReference(null)
    }
    claimedFocus = false
    super.onDetachedFromWindow()
  }

  /** Focus asked for while Android still removes a view stays on two views: it goes back once that is done.
   * A list that opens in this one's place takes the target over instead. */
  private class Return(val target: WeakReference<View>, private val root: View) : Runnable {
    override fun run() {
      if (returning !== this) return
      returning = null
      target.get()?.takeIf { it.isAttachedToWindow && it.rootView === root }?.requestFocus()
    }
  }

  private fun takeFocus() {
    if (!tv || !active || !autoFocus || claimedFocus || !isAttachedToWindow || recycler.hasFocus()) return
    val closing = returning
    val source = closing?.target?.get() ?: rootView.findFocus()
    if (source != null && source !== recycler) prior = WeakReference(source)
    claimedFocus = recycler.requestFocus()
    if (claimedFocus) returning = null
  }

  private fun giveFocusBack() {
    val target = prior.get()
    prior.clear()
    if (target?.isAttachedToWindow == true) target.requestFocus()
  }

  internal fun toTop(serial: Int) {
    if (top == serial) return
    top = serial
    manager.scrollToPositionWithOffset(0, 0)
    setCursor(initial(), reveal = false)
  }

  private fun reveal(index: Int) {
    if (index < 0 || index in manager.findFirstCompletelyVisibleItemPosition()..manager.findLastCompletelyVisibleItemPosition()) return
    val first = manager.findFirstVisibleItemPosition()
    val offset = if (first < 0 || index <= first) 0 else (recycler.height - rowHeight).coerceAtLeast(0)
    manager.scrollToPositionWithOffset(index, offset)
  }

  private fun repaint(index: Int) {
    val row = recycler.findViewHolderForAdapterPosition(index)?.itemView as? DrawnRow ?: return
    row.highlight(index == cursor && recycler.hasFocus())
  }

  private fun setCursor(index: Int, reveal: Boolean = true) {
    if (index < 0 || index == cursor) return
    val old = cursor
    cursor = index
    if (reveal) reveal(index)
    repaint(old)
    repaint(cursor)
  }

  // MainActivity asks the focused list before broadcasting nav keys to React.
  fun handleListKey(event: KeyEvent): Boolean {
    if (!active || !recycler.hasFocus()) return false
    val down = event.action == KeyEvent.ACTION_DOWN
    return when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
        if (!down) {
          reportFocus(rest = true)
          true
        } else {
          val step = if (event.keyCode == KeyEvent.KEYCODE_DPAD_DOWN) 1 else -1
          val next = if (columns == 1) rows.next(cursor, step) else {
            val at = cursor + step * columns
            at.takeIf { rowAt(it)?.canSelect == true } ?: -1
          }
          if (next < 0 && !trap) return false
          noteKey(event)
          setCursor(next)
          reportFocus(rest = false)
          true
        }
      }
      KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> {
        if (columns <= 1) {
          if (sideKeys) {
            if (!down && !event.isCanceled) onSide(mapOf("side" to if (event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) "left" else "right"))
            return true
          }
          if (trap && down) noteKey(event)
          return trap
        }
        val right = event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT
        val index = cursor + if (right != rtl) 1 else -1
        if (!down) {
          reportFocus(rest = true)
          return true
        }
        if (index < 0 || index / columns != cursor / columns || rowAt(index)?.canSelect != true) return trap
        noteKey(event)
        setCursor(index)
        reportFocus(rest = false)
          true
      }
      KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
        if (down && event.repeatCount == 0) {
          noteKey(event)
          selectDown = true
          pressedId = rowAt(cursor)?.id
          longPressed = false
          if (hasRowMenu) {
            postDelayed(contextPress, android.view.ViewConfiguration.getLongPressTimeout().toLong())
          } else {
            emitRow(cursor)
            selectDown = false
          }
        } else if (!down) {
          removeCallbacks(contextPress)
          if (selectDown && !longPressed && !event.isCanceled) emitRow(pressedId?.let { rows.indices[it] } ?: -1)
          selectDown = false
          pressedId = null
        }
        true
      }
      // The remote's options button closes what it opened.
      KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE, KeyEvent.KEYCODE_MENU -> {
        if (dismissible && !down && !event.isCanceled) onClose(emptyMap())
        dismissible
      }
      else -> false
    }
  }

  private fun noteKey(event: KeyEvent) {
    if (!diagnostics) return
    pendingKeys.addLast(event.eventTime)
    recycler.invalidate()
  }

  private fun fact(index: Int): Map<String, Any>? {
    val row = rowAt(index) ?: return null
    val view = recycler.findViewHolderForAdapterPosition(index)?.itemView ?: recycler
    val point = IntArray(2)
    view.getLocationInWindow(point)
    return mapOf("id" to row.id, "index" to index, "x" to point[0] / density, "y" to point[1] / density,
      "width" to view.width / density, "height" to view.height / density)
  }

  private fun emitRow(index: Int, menu: Boolean = false) {
    if (!active || rows.values.getOrNull(index)?.canSelect != true) return
    val event = fact(index) ?: return
    if (menu) onRowMenu(event) else onPick(event)
  }

  private fun reportFocus(rest: Boolean) {
    if (!observeFocus || !recycler.hasFocus()) return
    val now = SystemClock.uptimeMillis()
    if (!rest && !immediateFocus && now - lastFocus < 100) return
    val value = fact(cursor) ?: return
    lastFocus = now
    onRowFocus(value)
  }

  private fun reportWindow() {
    if (!observeWindow) return
    val first = manager.findFirstVisibleItemPosition()
    val last = manager.findLastVisibleItemPosition()
    if (first < 0 || last < 0) return
    val offset = ((first / columns) * rowHeight - (manager.findViewByPosition(first)?.top ?: 0)).coerceAtLeast(0)
    val window = Triple(first, last, offset)
    if (window == previousWindow) return
    previousWindow = window
    lastWindow = SystemClock.uptimeMillis()
    onWindow(mapOf("first" to first, "last" to last, "offset" to offset / density, "height" to recycler.height / density))
  }
}
