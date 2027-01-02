package app.ether.vela.collection

import android.content.Context
import android.graphics.Canvas
import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.OverScroller
import androidx.recyclerview.widget.ConcatAdapter
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt

class VelaCollectionView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onApplied by EventDispatcher()
  private val onRange by EventDispatcher()
  private val onItemFocus by EventDispatcher()
  private val onItemBlur by EventDispatcher()
  private val onLanePress by EventDispatcher()
  private val onItemPress by EventDispatcher()
  private val onItemLongPress by EventDispatcher()
  private val onReachEdge by EventDispatcher()
  private val onCollectionScroll by EventDispatcher()
  private val onPull by EventDispatcher()

  /** A replacement view has no cards: its first range tells the page to send them again. */
  private val instance = java.util.UUID.randomUUID().toString()
  internal var layoutPayload: String? = null
  internal var patchPayload: String? = null
  internal var commandPayload: String? = null
  internal var diagnostics = false
    set(value) {
      if (field == value) return
      field = value
      frameStart = 0
      lastFrame = 0
      frameCount = 0
      worstFrame = 0
      pendingKeyCount = 0
    }
  internal var allowPull = false
    set(value) {
      field = value
      updatePull()
    }
  internal val drawing = CardDrawing(context)
  internal val placeholder get() = model?.placeholder ?: EMPTY_STYLE
  internal val rtl get() = model?.rtl == true
  private val density = resources.displayMetrics.density
  internal fun pixels(points: Float) = (points * density).roundToInt()

  private val outer = object : RecyclerView(context) {
    override fun fling(velocityX: Int, velocityY: Int): Boolean {
      if (model?.lanes?.firstOrNull()?.available == null || grid == null) return super.fling(velocityX, velocityY)
      if (abs(velocityY) < minFlingVelocity || !canScrollVertically(if (velocityY > 0) 1 else -1)) return false
      startGridFling(velocityY.coerceIn(-maxFlingVelocity, maxFlingVelocity))
      return true
    }
  }
  private val pull = SwipeRefreshLayout(context)
  internal var header: View? = null
    private set
  private var headerHeight = 0
  private var lastHeaderFocus: WeakReference<View>? = null
  private var touchDownX = 0f
  private var touchDownY = 0f
  private var draggingHeader = false
  private var beganOnHeader = false
  private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
  private val spacer = HeaderAdapter()
  private val pool = RecyclerView.RecycledViewPool().apply { setMaxRecycledViews(0, 24) }
  private var model: CollectionLayout? = null
  private var sequence = 0
  private var serial = 0
  private var sentLayout: String? = null
  private var sentPatches: String? = null
  private var sentCommand: String? = null
  private val data = mutableMapOf<String, LaneState>()
  private var outerOffset = 0
  private var rowStarts = IntArray(0)
  private var cursor: Position? = null
  private var pendingFocus: Position? = null
  private var pendingGridReveal: Position? = null
  private var grid: Cards? = null
  private var rows: Rows? = null
  private var handledDirectionTime = -1L
  private var gridHold: GridHold? = null
  private val gridHoldFrame = Runnable { advanceGridHold() }
  private val gridScroller = OverScroller(context)
  private val gridFlingFrame = Runnable { advanceGridFling() }
  private var gridFlingDirection = 0
  private var gridFlingLast = 0
  private var gridFlingSpeed = 0f
  private var railHold: RailHold? = null
  private val railHoldFrame = Runnable { advanceRailHold() }
  private val gridArtwork = GridArtworkQueue<Any>()
  private val gridPosters = GridPosterCache(context)
  private var gridArtworkDirection = 1
  private var gridArtworkTravel = 0
  private var gridArtworkSample = 0L
  private var reportedPosterRange: Pair<IntRange, Int>? = null
  private var posterWindow: Triple<IntRange, Int, Int>? = null
  private val drainArtwork = Runnable { gridArtwork.drain() }
  private var selectedLong = false
  private data class HeldCardPress(val identity: CardPressIdentity, val downTime: Long, val rect: Map<String, Float>)
  private var selectedPress: HeldCardPress? = null
  private var queuedFocus: CollectionCardView? = null
  private var reported: Position? = null
  private var reportTime = 0L
  private val reportFocus = Runnable { flushFocus() }
  private val fireLong = Runnable {
    val held = selectedPress
    if (held != null && hasWindowFocus()) selectedLong = dispatchHeldPress(held, long = true)
  }
  private val tapDelay = android.view.ViewConfiguration.getLongPressTimeout().toLong()
  private val visibleWork = Runnable { visible() }
  private val pendingKeys = LongArray(32)
  private var pendingKeyCount = 0
  private var frameStart = 0L
  private var lastFrame = 0L
  private var frameCount = 0
  private var worstFrame = 0L

  private class GridHold(
    val downTime: Long, val lane: String, val column: Int, val visibleRow: Int,
    val direction: Int, var lastRepeat: Long,
  ) {
    val motion = CollectionHoldMotion(lastRepeat)
  }

  private class RailHold(
    val recycler: RecyclerView, val lane: String, val downTime: Long, val direction: Int,
    val centre: Float, val stride: Int, var lastRepeat: Long,
  ) {
    val motion = CollectionHoldMotion(lastRepeat)
  }

  private inner class LaneState(var lane: Lane, var ordinal: Int) {
    private var cachedTracks: List<Track>? = null
    private var widths = IntArray(0)

    fun widthBefore(index: Int): Int {
      val tracks = lane.tracks ?: return index * pixels(lane.cardWidth)
      if (tracks !== cachedTracks) {
        val sums = IntArray(tracks.size + 1)
        for (i in tracks.indices) sums[i + 1] = sums[i] + pixels(tracks[i].width)
        widths = sums
        cachedTracks = tracks
      }
      return widths[index.coerceIn(0, widths.lastIndex)]
    }

    val cards = android.util.SparseArray<Card>()
    var adapter: Cards? = null
    var lastRange: IntRange? = null
    var lastRangeSpeed = 0
    var remembered = 0
    var first = 0
    var firstOffset = 0
  }

  init {
    clipChildren = false
    clipToPadding = false
    prepare(outer)
    pull.addView(outer, ViewGroup.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    pull.isEnabled = false
    pull.setOnRefreshListener { model?.let { onPull(mapOf("generation" to it.generation)) } }
    addView(pull, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    outer.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
        if (dy != 0) {
          gridArtworkDirection = if (dy > 0) 1 else -1
          val now = SystemClock.uptimeMillis()
          val lane = model?.lanes?.firstOrNull()
          if (grid != null && lane != null && view.scrollState != RecyclerView.SCROLL_STATE_IDLE) {
            val pitch = pixels(lane.cardHeight + lane.rowGap).coerceAtLeast(1)
            val elapsed = (now - gridArtworkSample).takeIf { gridArtworkSample != 0L && it in 1..80 } ?: 16L
            gridArtworkTravel = (abs(dy).toDouble() * 320 / elapsed / pitch).roundToInt().coerceAtMost(8)
          }
          gridArtworkSample = now
        }
        outerOffset = scrollOffset() ?: (outerOffset + dy).coerceAtLeast(0)
        positionHeader()
        scheduleVisible()
      }
      override fun onScrollStateChanged(view: RecyclerView, state: Int) {
        if (state == RecyclerView.SCROLL_STATE_IDLE) {
          gridArtworkTravel = 0
          gridArtworkSample = 0
        }
        if (progressiveGrid) for (index in 0 until view.childCount) {
          (view.getChildAt(index) as? CollectionCardView)?.upgradeArtwork()
        }
        scheduleVisible()
      }
    })
  }

  private fun prepare(view: RecyclerView) {
    view.setHasFixedSize(true)
    view.itemAnimator = null
    view.clipChildren = false
    view.clipToPadding = false
    view.overScrollMode = OVER_SCROLL_NEVER
    view.preserveFocusAfterLayout = false
    view.isFocusable = false
    view.descendantFocusability = FOCUS_AFTER_DESCENDANTS
  }

  private fun updatePull() {
    pull.isEnabled = allowPull && model?.horizontal != true && !isTelevision
  }

  private val isTelevision get() = resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_TYPE_MASK ==
    android.content.res.Configuration.UI_MODE_TYPE_TELEVISION

  internal val progressiveGrid get() = !isTelevision && model?.let { !it.rows && !it.horizontal } == true

  internal val canUpgradeGrid get() = outer.scrollState == RecyclerView.SCROLL_STATE_IDLE

  internal fun posterPhase(phase: String, uri: String, preview: Boolean) {
    if (diagnostics) Log.i(TAG, "Vela poster ${if (preview) "preview" else "full"} $phase key=${uri.hashCode()} t=${SystemClock.elapsedRealtimeNanos()}")
  }

  internal fun gridArtworkRow(position: Position?): Int? {
    position ?: return null
    val lane = data[position.lane]?.lane ?: return null
    if (!isTelevision || model?.rows != false || model?.horizontal != false) return null
    return position.index / lane.columns
  }

  internal fun startGridArtwork(key: Any, row: Int, start: () -> Unit) {
    gridArtwork.enqueue(key, row, start)
    removeCallbacks(drainArtwork)
    postOnAnimation(drainArtwork)
  }

  internal fun finishGridArtwork(key: Any) {
    if (!gridArtwork.finish(key)) return
    removeCallbacks(drainArtwork)
    if (isAttachedToWindow) postOnAnimation(drainArtwork)
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        // The finger takes the list over while it still counts as moving, so this tap only stops it.
        finishGridFling(settle = false)
        touchDownX = event.x
        touchDownY = event.y
        val view = header
        beganOnHeader = view != null && view.visibility == VISIBLE && event.y >= view.translationY &&
          event.y < headerHeight + view.translationY
        draggingHeader = false
      }
      MotionEvent.ACTION_MOVE -> if (beganOnHeader && !draggingHeader) {
        val dy = abs(event.y - touchDownY)
        if (dy > touchSlop && dy > abs(event.x - touchDownX)) {
          draggingHeader = true
          val down = MotionEvent.obtain(event.downTime, event.downTime, MotionEvent.ACTION_DOWN, touchDownX, touchDownY, event.metaState)
          pull.dispatchTouchEvent(down)
          down.recycle()
          return true
        }
      }
    }
    return super.onInterceptTouchEvent(event)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!draggingHeader) return super.onTouchEvent(event)
    pull.dispatchTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      draggingHeader = false
      beganOnHeader = false
    }
    return true
  }

  internal fun refreshing(value: Boolean) { pull.isRefreshing = value }
  internal fun setHeader(next: View?) {
    if (header === next) return
    header?.let { removeView(it) }
    header = next
    if (next != null) {
      addView(next)
      next.addOnLayoutChangeListener { view, _, top, _, bottom, _, _, _, _ ->
        if (header === view && headerHeight != bottom - top) {
          headerHeight = bottom - top
          updateSpacer()
        }
      }
    } else {
      headerHeight = 0
      updateSpacer()
    }
  }

  override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean =
    if (child === header) false else super.drawChild(canvas, child, drawingTime)

  private fun updateSpacer() {
    outer.post {
      if (outer.adapter is ConcatAdapter) spacer.notifyItemChanged(0)
      positionHeader()
    }
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    pull.measure(MeasureSpec.makeMeasureSpec(right - left, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(bottom - top, MeasureSpec.EXACTLY))
    pull.layout(0, 0, right - left, bottom - top)
    positionHeader()
  }

  override fun requestLayout() {
    super.requestLayout()
    if (isAttachedToWindow) {
      removeCallbacks(layoutChildren)
      post(layoutChildren)
    }
  }

  private val layoutChildren = Runnable {
    if (width <= 0 || height <= 0) return@Runnable
    // React Native only lays this view out when its frame changes, and a child does not ask a parent that already
    // waits for a layout. Take that mark away, or the next request (a shelf with a new adapter) never arrives here.
    if (isLayoutRequested) layout(left, top, right, bottom)
    if (pull.isLayoutRequested) onLayout(false, 0, 0, width, height)
  }

  private fun positionHeader() {
    val view = header ?: return
    val holder = outer.findViewHolderForAdapterPosition(0)
    val first = (outer.layoutManager as? LinearLayoutManager)?.findFirstVisibleItemPosition() ?: 0
    val y = if (holder?.bindingAdapter === spacer) holder.itemView.top else if (first > 0 || outerOffset > 0)
      -headerHeight else 0
    view.translationY = y.toFloat()
    view.visibility = if (y <= -headerHeight && headerHeight > 0) INVISIBLE else VISIBLE
  }

  @Volatile private var destroyed = false

  internal fun dispose() {
    destroyed = true
    outer.adapter = null
    data.clear()
    pool.clear()
  }

  internal fun submit() {
    if (destroyed) return
    val layout = layoutPayload.takeIf { it != sentLayout }
    val patches = patchPayload.takeIf { it != sentPatches }
    val command = commandPayload.takeIf { it != sentCommand }
    sentLayout = layoutPayload
    sentPatches = patchPayload
    sentCommand = commandPayload
    if (layout == null && patches == null && command == null) return
    // The executor preserves transport order across independently arriving prop batches.
    parser.execute {
      if (destroyed) return@execute
      try {
        val next = layout?.let { CollectionLayout(JSONObject(it)) }
        val updates = patches?.let { JSONArray(it).let { list -> list.mapEntries { Patch(list.getJSONObject(it)) } } }.orEmpty()
        val move = command?.let(::JSONObject)
        handler.post {
          if (destroyed) return@post
          if (next != null) applyLayout(next)
          if (updates.isNotEmpty()) applyPatches(updates)
          if (move != null) applyCommand(move)
        }
      } catch (error: Exception) {
        // JSONObject errors can contain the input. It may include authenticated artwork URLs.
        Log.w(TAG, "Invalid collection payload (${error.javaClass.simpleName})")
      }
    }
  }

  private val handler = android.os.Handler(android.os.Looper.getMainLooper())

  private fun applyLayout(next: CollectionLayout) {
    val previous = model
    if (previous != null && next.generation < previous.generation) return
    if (previous == next) return
    model = next
    if (next.rows && !next.horizontal) {
      var start = 0
      rowStarts = IntArray(next.lanes.size) { index ->
        val lane = next.lanes[index]
        val rowStart = start
        start += pixels(lane.heading?.float("height") ?: 0f) + pixels(lane.cardHeight + lane.rowGap)
        rowStart
      }
    }
    val newGeneration = next.generation != previous?.generation
    val oldRows = previous?.lanes.orEmpty()
    val appendedRows = next.rows && !next.horizontal && next.lanes.size >= oldRows.size
    val sameGeometry = previous != null && previous.rows == next.rows && previous.horizontal == next.horizontal &&
      previous.rtl == next.rtl && previous.insetTop == next.insetTop && previous.insetBottom == next.insetBottom &&
      (appendedRows || oldRows.size == next.lanes.size) && oldRows.indices.all {
        oldRows[it].copy(total = 0, heading = null, available = null) ==
          next.lanes[it].copy(total = 0, heading = null, available = null)
      }
    if (!newGeneration && sameGeometry) {
      for ((index, lane) in next.lanes.withIndex()) {
        val state = data[lane.id]
        if (state == null) {
          val added = LaneState(lane, index)
          data[lane.id] = added
          rows?.append(added)
          continue
        }
        val before = state.lane
        state.lane = lane
        if (before.total != lane.total || before.itemCount != lane.itemCount) {
          state.lastRange = null
          if (lane.total < before.total) {
            for (i in state.cards.size() - 1 downTo 0) if (state.cards.keyAt(i) >= lane.total) state.cards.removeAt(i)
          }
          if (lane.itemCount > before.itemCount)
            state.adapter?.notifyItemRangeInserted(before.itemCount, lane.itemCount - before.itemCount)
          else if (lane.itemCount < before.itemCount)
            state.adapter?.notifyItemRangeRemoved(lane.itemCount, before.itemCount - lane.itemCount)
        }
        if (before.heading?.toString() != lane.heading?.toString()) rows?.notifyItemChanged(index)
      }
    } else {
      finishGridFling()
      if (newGeneration) {
        finishGridHold(restore = false)
        finishRailHold(restore = false)
        sequence = 0
        serial = 0
        cursor = null
        pendingFocus = null
        pendingGridReveal = null
        reported = null
        data.clear()
        outerOffset = 0
      }
      for ((index, lane) in next.lanes.withIndex()) data.getOrPut(lane.id) { LaneState(lane, index) }.apply {
        this.lane = lane
        ordinal = index
        lastRange = null
      }
      outer.layoutDirection = if (next.rtl) LAYOUT_DIRECTION_RTL else LAYOUT_DIRECTION_LTR
      outer.setPadding(0, pixels(next.insetTop), 0, pixels(next.insetBottom))
      outer.visibility = VISIBLE
      outer.setRecycledViewPool(RecyclerView.RecycledViewPool())
      grid = null
      gridPosters.clear()
      gridArtworkDirection = 1
      gridArtworkTravel = 0
      gridArtworkSample = 0
      reportedPosterRange = null
      posterWindow = null
      rows = null
      val stable = ConcatAdapter.Config.Builder().setStableIdMode(ConcatAdapter.Config.StableIdMode.ISOLATED_STABLE_IDS).build()
      when {
        next.horizontal -> {
          val state = next.lanes.firstOrNull()?.let { data[it.id] } ?: return
          configureRail(outer, state)
        }
        next.rows -> {
          outer.layoutManager = LinearLayoutManager(context)
          rows = Rows(next.lanes.mapNotNull { data[it.id] }.toMutableList()).also { outer.adapter = ConcatAdapter(stable, spacer, it) }
        }
        else -> {
          val state = next.lanes.firstOrNull()?.let { data[it.id] } ?: return
          outer.layoutManager = object : GridLayoutManager(context, state.lane.columns) {
            override fun onRequestChildFocus(
              parent: RecyclerView, state: RecyclerView.State, child: View, focused: View?,
            ): Boolean {
              if (isTelevision && child is CollectionCardView) return true
              return super.onRequestChildFocus(parent, state, child, focused)
            }

            override fun calculateExtraLayoutSpace(state: RecyclerView.State, extraLayoutSpace: IntArray) {
              super.calculateExtraLayoutSpace(state, extraLayoutSpace)
              val hold = gridHold ?: return
              // Attach the next screen just outside the viewport so Glide can
              // finish its sized decodes before those cards move into view.
              val edge = if (hold.direction > 0) 1 else 0
              extraLayoutSpace[edge] = maxOf(extraLayoutSpace[edge], outer.height)
            }
          }.apply {
            spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
              override fun getSpanSize(position: Int) = if (position == 0) spanCount else 1
            }
          }
          outer.setPadding(pixels(if (rtl) state.lane.trailing else state.lane.leading), pixels(next.insetTop),
            pixels(if (rtl) state.lane.leading else state.lane.trailing), pixels(next.insetBottom))
          grid = Cards(state, false).also { outer.adapter = ConcatAdapter(stable, spacer, it) }
        }
      }
      updatePull()
    }
    scheduleVisible()
  }

  private fun applyPatches(patches: List<Patch>) {
    val generation = model?.generation ?: return
    val accepted = patches.filter { it.generation == generation && it.sequence > sequence }
    for (patch in accepted) {
      if (patch.sequence != sequence + 1) break
      for (page in patch.pages) {
        val state = data[page.lane] ?: continue
        val end = minOf(page.start + page.cards.size, state.lane.total)
        val start = page.start.coerceAtLeast(0)
        for (index in start until end) {
          val card = page.cards[index - page.start]
          if (card == null) state.cards.remove(index) else state.cards.put(index, card)
        }
        val displayedEnd = minOf(end, state.lane.itemCount)
        if (displayedEnd > start) state.adapter?.notifyItemRangeChanged(start, displayedEnd - start, CARD_UPDATE)
      }
      sequence = patch.sequence
    }
    if (accepted.isNotEmpty()) {
      if (diagnostics) Log.i(TAG, "Vela native ${surface()} patches generation=$generation applied=$sequence received=${accepted.last().sequence}")
      onApplied(mapOf("generation" to generation, "sequence" to sequence, "instance" to instance))
      if (grid != null && (!isTelevision || model?.lanes?.firstOrNull()?.available != null)) scheduleVisible()
    }
  }

  /** Logical horizontal offset, including the real lengths of mixed tracks. */
  private fun railOffset(state: LaneState, first: Int, recycler: RecyclerView = outer): Int? {
    val manager = recycler.layoutManager as? LinearLayoutManager ?: return null
    val item = manager.findViewByPosition(first) ?: return null
    val before = state.widthBefore(first)
    val leading = if (rtl) recycler.width - recycler.paddingRight - manager.getDecoratedRight(item)
      else manager.getDecoratedLeft(item) - recycler.paddingLeft
    return (before + first * pixels(state.lane.columnGap) - leading).coerceAtLeast(0)
  }

  private fun railWidth(state: LaneState): Int {
    val lane = state.lane
    return state.widthBefore(lane.total) + (lane.total - 1).coerceAtLeast(0) * pixels(lane.columnGap) +
      pixels(lane.leading) + pixels(lane.trailing)
  }

  private fun applyCommand(value: JSONObject) {
    val layout = model ?: return
    if (value.optInt("generation") != layout.generation || value.optInt("serial") <= serial) return
    serial = value.getInt("serial")
    if (layout.horizontal && value.has("offset")) {
      val state = layout.lanes.firstOrNull()?.let { data[it.id] } ?: return
      val first = (outer.layoutManager as? LinearLayoutManager)?.findFirstVisibleItemPosition() ?: return
      val current = railOffset(state, first) ?: return
      val next = pixels(value.float("offset")).coerceIn(0, (railWidth(state) - outer.width).coerceAtLeast(0))
      val delta = (next - current) * (if (rtl) -1 else 1)
      if (value.optBoolean("animated") && !layout.reduceMotion) outer.smoothScrollBy(delta, 0)
      else outer.scrollBy(delta, 0)
      return
    }
    val lane = value.optString("lane", layout.lanes.firstOrNull()?.id ?: return)
    val index = value.optInt("index", -1)
    if (index < 0) {
      outerOffset = 0
      outer.scrollToPosition(0)
      positionHeader()
      return
    }
    move(Position(lane, index), value.optBoolean("focus"))
  }

  private fun configureRail(view: RecyclerView, state: LaneState) {
    val lane = state.lane
    val manager = LinearLayoutManager(context, RecyclerView.HORIZONTAL, false).apply { initialPrefetchItemCount = 4 }
    view.layoutManager = manager
    view.setRecycledViewPool(pool)
    view.layoutDirection = if (rtl) LAYOUT_DIRECTION_RTL else LAYOUT_DIRECTION_LTR
    view.setPaddingRelative(pixels(lane.leading), view.paddingTop, pixels(lane.trailing), view.paddingBottom)
    view.adapter = Cards(state, true)
    manager.scrollToPositionWithOffset(state.first, state.firstOffset)
  }

  private fun scrollOffset(): Int? {
    val layout = model ?: return null
    if (layout.horizontal) return 0
    val manager = outer.layoutManager as? LinearLayoutManager ?: return null
    val first = manager.findFirstVisibleItemPosition()
    val view = manager.findViewByPosition(first) ?: return null
    val top = manager.getDecoratedTop(view) - outer.paddingTop
    if (first == 0) return (-top).coerceAtLeast(0)
    val index = first - 1
    val leading = if (layout.rows) rowStarts.getOrNull(index) ?: 0 else {
      val lane = layout.lanes.firstOrNull() ?: return null
      index / lane.columns * (pixels(lane.cardHeight) + pixels(lane.rowGap))
    }
    return (headerHeight + leading - top).coerceAtLeast(0)
  }

  private fun scheduleVisible() {
    removeCallbacks(visibleWork)
    postOnAnimation(visibleWork)
  }

  private fun visible() {
    val layout = model ?: return
    val manager = outer.layoutManager as? LinearLayoutManager ?: return
    val first = manager.findFirstVisibleItemPosition()
    val end = manager.findLastVisibleItemPosition()
    if (first < 0 || end < first) return
    if (layout.horizontal || !layout.rows) {
      val lane = layout.lanes.firstOrNull() ?: return
      val skip = if (layout.horizontal) 0 else 1
      reportRange(lane.id, first - skip, end - skip + 1)
      if (grid != null && !layout.horizontal && (!isTelevision || lane.available != null)) {
        val state = data[lane.id]
        if (state != null) {
          val ahead = gridPosterAhead(first - 1, end, lane.columns, lane.itemCount, gridArtworkDirection, gridArtworkTravel)
          val window = Triple(ahead, outer.width, sequence)
          if (posterWindow != window) {
            posterWindow = window
            val widthSamples = IntArray(lane.columns)
            for (index in maxOf(1, first)..end) {
              val holder = outer.findViewHolderForAdapterPosition(index)?.itemView as? CollectionCardView ?: continue
              widthSamples[(index - 1) % lane.columns] = holder.width
            }
            val known = ahead.count { state.cards[it] != null }
            val report = ahead to known
            if (diagnostics && report != reportedPosterRange) {
              reportedPosterRange = report
              val visibleKnown = (maxOf(0, first - 1) until end).count { state.cards[it] != null }
              Log.i(TAG, "poster ahead from=${ahead.first} through=${ahead.last} known=$known visibleKnown=$visibleKnown visible=${end - maxOf(0, first - 1)}")
            }
            val keep = maxOf(lane.columns, end - first + 1) * 4
            gridPosters.update(ahead, (first - 1).coerceAtLeast(0) until end, gridArtworkDirection > 0, keep, progressiveGrid, state.cards::get, { index, card ->
              val width = widthSamples[index % lane.columns]
              if (width <= 0) null else
                drawing.scene(card.rest, width.toFloat(), pixels(lane.cardHeight).toFloat(), rtl).images
            }, { uri, width -> if (isTelevision) gridArtworkURL(uri, width) else uri }, {
              posterWindow = null
              if (isAttachedToWindow) scheduleVisible()
            })
          }
        }
      }
    } else {
      for (index in maxOf(1, first) .. end) {
        val row = outer.findViewHolderForAdapterPosition(index) as? RowHolder ?: continue
        row.report()
      }
    }
    if (layout.horizontal && layout.pager) {
      val state = layout.lanes.firstOrNull()?.let { data[it.id] } ?: return
      val offset = railOffset(state, first) ?: return
      onCollectionScroll(mapOf("generation" to layout.generation, "offset" to offset / density, "index" to first,
        "width" to outer.width / density, "contentWidth" to railWidth(state) / density))
    } else if (!layout.horizontal) {
      onCollectionScroll(mapOf("generation" to layout.generation, "offset" to outerOffset / density,
        "index" to (first - 1).coerceAtLeast(0)))
    }
  }

  private fun reportRange(id: String, first: Int, end: Int, edge: Boolean = false) {
    val state = data[id] ?: return
    // Request the card data that the poster warmer will need, in addition to the
    // normal overscan. JS aligns the range to its own page boundaries.
    val posterAhead = if (grid != null)
      gridPosterAhead(first, end, state.lane.columns, state.lane.itemCount, gridArtworkDirection, gridArtworkTravel)
      else IntRange.EMPTY
    val start = minOf(first - 12, if (posterAhead.isEmpty()) first else posterAhead.first).coerceAtLeast(0)
    val holdingForward = gridHold?.let { it.lane == id && it.direction > 0 } == true
    val stride = pixels(state.lane.cardHeight + state.lane.rowGap).coerceAtLeast(1)
    val flingRows = if (gridFlingDirection > 0 && state.lane.available != null)
      (gridFlingSpeed / stride).toInt().coerceIn(0, 40) else 0
    val speed = state.lane.columns * if (holdingForward) GRID_ROWS_PER_SECOND else flingRows
    val normalEnd = end + if (holdingForward) maxOf(12, speed) else 12
    val stop = maxOf(normalEnd, if (posterAhead.isEmpty()) end else posterAhead.last + 1).coerceAtMost(state.lane.total)
    val range = start until stop
    val previous = state.lastRange
    if (range.isEmpty() || !edge && speed == state.lastRangeSpeed &&
      (range == previous || previous != null && first >= previous.first + 3 && end <= previous.last - 2 &&
        (posterAhead.isEmpty() || posterAhead.first in previous && posterAhead.last in previous))) return
    state.lastRange = range
    state.lastRangeSpeed = speed
    val generation = model?.generation ?: return
    if (diagnostics) Log.i(TAG, "Vela native ${surface()} range generation=$generation start=$start end=$stop")
    onRange(mapOf("generation" to generation, "lane" to id, "start" to start, "end" to stop, "speed" to speed, "edge" to edge,
      "instance" to instance, "sequence" to sequence))
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_UP && isSelectKey(event.keyCode) && finishCardPress(event)) return true
    railHold?.let { hold ->
      val expected = if (hold.direction > 0) KeyEvent.KEYCODE_DPAD_RIGHT else KeyEvent.KEYCODE_DPAD_LEFT
      if (event.downTime == hold.downTime && event.keyCode == expected) {
        if (event.action == KeyEvent.ACTION_UP) finishRailHold(restore = !event.isCanceled)
        else if (event.action == KeyEvent.ACTION_DOWN) hold.lastRepeat = SystemClock.uptimeMillis()
        return true
      }
      finishRailHold()
    }
    val hold = gridHold ?: return super.dispatchKeyEvent(event)
    val directionKey = if (hold.direction > 0) KeyEvent.KEYCODE_DPAD_DOWN else KeyEvent.KEYCODE_DPAD_UP
    if (event.keyCode == directionKey && event.downTime == hold.downTime) {
      if (event.action == KeyEvent.ACTION_UP) finishGridHold()
      else if (event.action == KeyEvent.ACTION_DOWN) hold.lastRepeat = SystemClock.uptimeMillis()
      return true
    }
    finishGridHold()
    return super.dispatchKeyEvent(event)
  }

  private fun startGridHold(position: Position, lane: Lane, direction: Int, event: KeyEvent): Boolean {
    val manager = outer.layoutManager as? GridLayoutManager ?: return false
    val first = (manager.findFirstVisibleItemPosition() - 1).coerceAtLeast(0)
    val visibleRow = (position.index / lane.columns - first / lane.columns).coerceAtLeast(0)
    val now = SystemClock.uptimeMillis()
    gridHold = GridHold(event.downTime, lane.id, position.index % lane.columns, visibleRow, direction, now)
    gridArtworkDirection = direction
    outer.isFocusable = true
    outer.descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    if (!outer.requestFocus()) {
      finishGridHold(restore = false)
      return false
    }
    pendingFocus = null
    pendingGridReveal = null
    scheduleVisible()
    postOnAnimation(gridHoldFrame)
    return true
  }

  private fun advanceGridHold() {
    val hold = gridHold ?: return
    val lane = data[hold.lane]?.lane
    val now = SystemClock.uptimeMillis()
    if (!outer.isFocused || !hasWindowFocus()) {
      finishGridHold(restore = false)
      return
    }
    val more = hold.direction > 0 && lane != null && lane.itemCount < lane.total
    if (lane == null || now - hold.lastRepeat > GRID_REPEAT_TIMEOUT ||
      !more && !outer.canScrollVertically(hold.direction)) {
      finishGridHold()
      return
    }
    val stride = pixels(lane.cardHeight + lane.rowGap)
    val speed = (stride * GRID_ROWS_PER_SECOND).toFloat()
    val step = hold.motion.pixels(now, speed)
    scrollPreparedGrid(lane, hold.direction, step, speed)
    postOnAnimation(gridHoldFrame)
  }

  private fun startGridFling(velocity: Int) {
    finishGridFling(settle = false)
    gridFlingDirection = if (velocity > 0) 1 else -1
    gridArtworkDirection = gridFlingDirection
    gridFlingSpeed = abs(velocity).toFloat()
    gridFlingLast = 0
    gridScroller.fling(0, 0, 0, velocity, 0, 0, Int.MIN_VALUE, Int.MAX_VALUE)
    scheduleVisible()
    postOnAnimation(gridFlingFrame)
  }

  private fun advanceGridFling() {
    val lane = model?.lanes?.firstOrNull()
    if (lane == null || gridFlingDirection == 0 || !gridScroller.computeScrollOffset()) {
      finishGridFling()
      return
    }
    val current = gridScroller.currY
    gridFlingSpeed = gridScroller.currVelocity
    scrollPreparedGrid(lane, gridFlingDirection, abs(current - gridFlingLast), gridFlingSpeed)
    gridFlingLast = current
    postOnAnimation(gridFlingFrame)
  }

  private fun finishGridFling(settle: Boolean = true) {
    if (gridFlingDirection == 0) return
    removeCallbacks(gridFlingFrame)
    gridScroller.forceFinished(true)
    gridFlingDirection = 0
    // RecyclerView left the drag to this fling and still reports it. Full posters wait for idle.
    if (settle) outer.stopScroll()
  }

  private fun scrollPreparedGrid(lane: Lane, direction: Int, step: Int, speed: Float) {
    if (step == 0) return
    if (lane.available == null) {
      outer.scrollBy(0, direction * step)
      return
    }
    val state = data[lane.id] ?: return
    val stride = (pixels(lane.cardHeight) + pixels(lane.rowGap)).coerceAtLeast(1)
    val edge = gridVisibleEdge(outerOffset - headerHeight, outer.height, outer.paddingTop, direction > 0)
    val first = if (direction > 0) (edge.toDouble() / stride).toInt().coerceAtLeast(0)
      else Math.floorDiv(edge - 1, stride)
    val rowCount = (lane.itemCount + lane.columns - 1) / lane.columns
    val last = first + direction * 3
    var remaining = Int.MAX_VALUE
    for (row in if (direction > 0) first..last else first downTo last) {
      if (row < 0 || row >= rowCount) break
      val start = row * lane.columns
      val end = minOf(start + lane.columns, lane.itemCount)
      if ((start until end).all { i -> state.cards[i]?.let { gridPosters.ready(i, it) || gridCardPainted(i) } == true }) continue
      val limit = if (direction > 0) row * stride - edge else edge - (row + 1) * stride
      // A drag can already have exposed part of this row. Let it leave the viewport.
      if (limit < 0) continue
      remaining = limit
      break
    }
    val ready = collectionReadyStep(step, speed, remaining)
    if (ready > 0) outer.scrollBy(0, direction * ready)
  }

  private fun gridCardPainted(index: Int): Boolean =
    (outer.findViewHolderForAdapterPosition(index + 1)?.itemView as? CollectionCardView)?.pictureReady == true

  private fun startRailHold(view: CollectionCardView, position: Position, lane: Lane, direction: Int, event: KeyEvent): Boolean {
    val recycler = view.parent as? RecyclerView ?: return false
    if (!recycler.canScrollHorizontally(direction)) return false
    val stride = pixels((lane.tracks?.getOrNull(position.index)?.width ?: lane.cardWidth) + lane.columnGap)
    val centre = view.left + view.width / 2f
    railHold = RailHold(recycler, lane.id, event.downTime, direction, centre, stride, SystemClock.uptimeMillis())
    recycler.isFocusable = true
    recycler.descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    if (!recycler.requestFocus()) {
      finishRailHold(restore = false)
      return false
    }
    pendingFocus = null
    postOnAnimation(railHoldFrame)
    return true
  }

  private fun advanceRailHold() {
    val hold = railHold ?: return
    val now = SystemClock.uptimeMillis()
    if (!hold.recycler.isFocused || !hasWindowFocus()) {
      finishRailHold(restore = false)
      return
    }
    if (now - hold.lastRepeat > GRID_REPEAT_TIMEOUT || !hold.recycler.canScrollHorizontally(hold.direction)) {
      finishRailHold()
      return
    }
    val step = hold.motion.pixels(now, hold.stride * RAIL_CARDS_PER_SECOND)
    if (step != 0) hold.recycler.scrollBy(step * hold.direction, 0)
    postOnAnimation(railHoldFrame)
  }

  private fun finishRailHold(restore: Boolean = true) {
    val hold = railHold ?: return
    railHold = null
    removeCallbacks(railHoldFrame)
    val recycler = hold.recycler
    recycler.descendantFocusability = FOCUS_AFTER_DESCENDANTS
    val lane = data[hold.lane]?.lane
    val manager = recycler.layoutManager as? LinearLayoutManager
    if (restore && lane != null && lane.total > 0 && manager != null) {
      val logical = if (rtl) -hold.direction else hold.direction
      val card = recycler.findChildViewUnder(hold.centre, recycler.height / 2f) as? CollectionCardView
      val index = if (!recycler.canScrollHorizontally(hold.direction)) {
        if (logical > 0) lane.total - 1 else 0
      } else card?.position?.index ?: manager.findFirstVisibleItemPosition()
      if (index in 0 until lane.total) move(Position(lane.id, index), true)
      scheduleVisible()
    }
    recycler.isFocusable = false
  }

  private fun finishGridHold(restore: Boolean = true) {
    val hold = gridHold ?: return
    gridHold = null
    removeCallbacks(gridHoldFrame)
    outer.descendantFocusability = FOCUS_AFTER_DESCENDANTS
    if (restore) {
      val lane = data[hold.lane]?.lane
      val manager = outer.layoutManager as? GridLayoutManager
      if (lane != null && lane.total > 0 && manager != null) {
        val first = (manager.findFirstVisibleItemPosition() - 1).coerceIn(0, lane.total - 1)
        val last = (manager.findLastVisibleItemPosition() - 1).coerceIn(first, lane.total - 1)
        val index = ((first / lane.columns + hold.visibleRow) * lane.columns + hold.column).coerceIn(first, last)
        move(Position(hold.lane, index), true, reveal = true)
      }
      scheduleVisible()
    }
    if (pendingGridReveal == null) outer.isFocusable = false
  }

  internal fun focused(view: CollectionCardView) {
    val position = view.position ?: return
    cursor = position
    if (isTelevision && view.parent === outer && model?.let { !it.rows && !it.horizontal } == true) {
      // RecyclerView reveals the untransformed child; the lifted poster can still
      // extend above it. Reveal the painted bounds after the new pose is applied.
      view.post { if (view.isFocused && view.position == position) revealFocusedGridCard(view) }
    }
    data[position.lane]?.remembered = position.index
    if (pendingFocus == position) pendingFocus = null
    if (pendingGridReveal == position) {
      view.post {
        if (pendingGridReveal == position && view.position == position && view.isFocused) {
          pendingGridReveal = null
          outer.isFocusable = false
        }
      }
    }
    queuedFocus = view
    val now = SystemClock.uptimeMillis()
    if (now - reportTime >= 100L) flushFocus()
    else {
      removeCallbacks(reportFocus)
      postDelayed(reportFocus, 100L - (now - reportTime))
    }
  }

  private fun revealFocusedGridCard(view: CollectionCardView) {
    val bounds = android.graphics.RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
    view.matrix.mapRect(bounds)
    val gutter = pixels(4f)
    val top = view.top + kotlin.math.floor(bounds.top).toInt() - gutter
    val bottom = view.top + kotlin.math.ceil(bounds.bottom).toInt() + gutter
    val upper = outer.paddingTop
    val lower = outer.height - outer.paddingBottom
    val distance = when {
      top < upper -> top - upper
      bottom > lower -> bottom - lower
      else -> 0
    }
    if (distance != 0) outer.scrollBy(0, distance)
  }

  private fun flushFocus() {
    val view = queuedFocus ?: return
    queuedFocus = null
    if (!view.isFocused || reported == view.position) return
    val selection = selection(view) ?: return
    reportTime = SystemClock.uptimeMillis()
    reported = view.position
    onItemFocus(selection)
  }

  private fun identity(view: CollectionCardView): CardPressIdentity? {
    val item = view.card ?: return null
    val position = view.position ?: return null
    return CardPressIdentity(model?.generation ?: return null, position, item.id)
  }

  private fun CardPressIdentity.payload(): Map<String, Any> =
    mapOf("generation" to generation, "lane" to position.lane, "index" to position.index, "id" to id)

  private fun selection(view: CollectionCardView): Map<String, Any>? = identity(view)?.payload()

  private fun cardRect(view: CollectionCardView): Map<String, Float> {
    val origin = IntArray(2)
    view.getLocationInWindow(origin)
    return mapOf("left" to origin[0] / density, "top" to origin[1] / density,
      "right" to (origin[0] + view.width) / density, "bottom" to (origin[1] + view.height) / density)
  }

  internal fun press(view: CollectionCardView, long: Boolean): Boolean {
    val selection = selection(view) ?: return false
    if (long) onItemLongPress(selection + ("rect" to cardRect(view)))
    else onItemPress(selection)
    return true
  }

  private fun dispatchHeldPress(held: HeldCardPress, long: Boolean): Boolean {
    val original = held.identity
    val cards = data[original.position.lane]?.cards ?: return false
    val originalIndex = original.position.index
    val index = if (cards[originalIndex]?.id == original.id) originalIndex else {
      val offset = (0 until cards.size()).firstOrNull { cards.valueAt(it).id == original.id } ?: return false
      cards.keyAt(offset)
    }
    val target = original.heldAction(model?.generation, cards[index]?.id) ?: return false
    val selection = target.copy(position = target.position.copy(index = index)).payload()
    if (long) onItemLongPress(selection + ("rect" to held.rect))
    else onItemPress(selection)
    return true
  }

  private fun finishCardPress(event: KeyEvent): Boolean {
    val held = selectedPress?.takeIf { it.downTime == event.downTime } ?: return false
    removeCallbacks(fireLong)
    selectedPress = null
    if (!event.isCanceled && !selectedLong) dispatchHeldPress(held, long = false)
    return true
  }

  private fun isSelectKey(key: Int): Boolean =
    key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER || key == KeyEvent.KEYCODE_NUMPAD_ENTER

  internal fun cardKey(view: CollectionCardView, event: KeyEvent): Boolean {
    val key = event.keyCode
    val down = event.action == KeyEvent.ACTION_DOWN
    if (isSelectKey(key)) {
      if (down && event.repeatCount == 0) {
        removeCallbacks(fireLong)
        selectedLong = false
        selectedPress = identity(view)?.let { HeldCardPress(it, event.downTime, cardRect(view)) }
        if (selectedPress != null) postDelayed(fireLong, tapDelay)
      } else if (!down) finishCardPress(event)
      return true
    }
    if (key == KeyEvent.KEYCODE_MENU) {
      if (!down && !event.isCanceled) press(view, true)
      return true
    }
    val across = when (key) { KeyEvent.KEYCODE_DPAD_LEFT -> -1; KeyEvent.KEYCODE_DPAD_RIGHT -> 1; else -> 0 }
    val vertical = when (key) { KeyEvent.KEYCODE_DPAD_UP -> -1; KeyEvent.KEYCODE_DPAD_DOWN -> 1; else -> 0 }
    if (across == 0 && vertical == 0) return false
    if (!down) {
      if (queuedFocus != null) {
        removeCallbacks(reportFocus)
        postDelayed(reportFocus, maxOf(0L, 100L - (SystemClock.uptimeMillis() - reportTime)))
      }
      return handledDirectionTime == event.downTime
    }
    val layout = model ?: return false
    val from = pendingFocus ?: view.position ?: return false
    val state = data[from.lane] ?: return false
    val logical = if (rtl) -across else across
    val index = when {
      layout.rows && logical != 0 -> (from.index + logical).takeIf { it in 0 until state.lane.total }
      layout.rows -> null
      else -> gridDestination(from.index, state.lane.total, state.lane.columns, logical, vertical)
    }
    if (event.repeatCount == 0 && state.lane.itemCount < state.lane.total &&
      (vertical > 0 || logical > 0)) {
      val last = (outer.layoutManager as? LinearLayoutManager)?.findLastVisibleItemPosition()?.minus(1) ?: from.index
      val edge = maxOf(index ?: from.index, last + state.lane.columns)
      if (edge >= state.lane.itemCount) reportRange(from.lane, from.index, edge + 1, edge = true)
    }
    var to = index?.let { Position(from.lane, it) }
    if (to == null && layout.rows && !layout.horizontal && vertical != 0) {
      val laneNumber = state.ordinal
      val next = layout.lanes.getOrNull(laneNumber + vertical)
      if (next != null && next.total > 0) to = Position(next.id, minOf(data[next.id]?.remembered ?: 0, next.total - 1))
    }
    if (to == null) {
      // Let platform focus leave vertically or enter an adjacent React control.
      val name = when (key) {
        KeyEvent.KEYCODE_DPAD_LEFT -> "left"
        KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
        KeyEvent.KEYCODE_DPAD_UP -> "up"
        else -> "down"
      }
      if (event.repeatCount == 0) selection(view)?.let { onReachEdge(it + ("direction" to name)) }
      if (!layout.horizontal && vertical < 0 && returnToHeader()) {
        handledDirectionTime = event.downTime
        return true
      }
      return (layout.rows && across != 0) || (!layout.rows && layout.letterExit && logical > 0)
    }
    handledDirectionTime = event.downTime
    if (layout.rows && !layout.reduceMotion && isTelevision && event.repeatCount > 0 && across != 0 &&
      startRailHold(view, from, state.lane, across, event)) return true
    if (!layout.rows && !layout.horizontal && !layout.reduceMotion && event.repeatCount > 0 && vertical != 0 &&
      startGridHold(from, state.lane, vertical, event)) return true
    if (to.lane == from.lane && to.index >= state.lane.itemCount) return true
    if (diagnostics && pendingKeyCount < pendingKeys.size) pendingKeys[pendingKeyCount++] = event.eventTime
    move(to, true)
    return true
  }

  private fun holdsControl(view: View): Boolean = view.visibility == VISIBLE && (view.isFocusable && view.isEnabled ||
    view is ViewGroup && (0 until view.childCount).any { holdsControl(view.getChildAt(it)) })

  private fun returnToHeader(): Boolean {
    val view = header
    if (view == null || headerHeight == 0) return leaveAbove(view)
    view.visibility = VISIBLE
    val remembered = lastHeaderFocus?.get()
    val focusables = ArrayList<View>()
    if (remembered == null || !remembered.isAttachedToWindow) view.addFocusables(focusables, FOCUS_UP)
    val target = remembered?.takeIf { it.isAttachedToWindow } ?: focusables.lastOrNull(::holdsControl)
    if (target == null) {
      positionHeader()
      return leaveAbove(view)
    }
    (outer.layoutManager as? LinearLayoutManager)?.scrollToPositionWithOffset(0, 0)
    outerOffset = 0
    view.translationY = 0f
    return target.requestFocus(FOCUS_UP)
  }

  /** Up from the first row with no control in the list's header. The list would answer that press by scrolling to
   * the header and keeping the focus, so the page is asked what lies above. The header is left out: a focus
   * guide in it offers itself to the search and then takes nothing. */
  private fun leaveAbove(view: View?): Boolean {
    val card = outer.findFocus() ?: return false
    val group = view as? ViewGroup
    val focusability = group?.descendantFocusability
    group?.descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    val next = try { focusSearch(card, FOCUS_UP) } finally { if (focusability != null) group.descendantFocusability = focusability }
    if (next == null || next === card || next === this) return false
    return next.requestFocus(FOCUS_UP)
  }

  private fun move(position: Position, focus: Boolean, reveal: Boolean = false) {
    val layout = model ?: return
    val state = data[position.lane] ?: return
    if (position.index !in 0 until state.lane.total) return
    if (focus) {
      pendingFocus = position
      pendingGridReveal = position.takeIf { reveal }
      // A row that ends a hold still has the focus. Losing it here would send the focus, and the
      // row's scroll, to its first card before the right one takes it.
      if (!reveal && gridHold == null && !(layout.horizontal && outer.isFocused)) outer.isFocusable = false
    }
    if (layout.rows && !layout.horizontal) {
      val lane = state.ordinal + 1
      val holder = outer.findViewHolderForAdapterPosition(lane) as? RowHolder
      if (holder == null) {
        (outer.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(lane, 0)
        if (!focus) state.first = position.index
      } else moveCard(holder.rail, state, position.index, focus, 0)
    } else {
      moveCard(outer, state, position.index, focus, if (layout.horizontal) 0 else 1)
    }
  }

  private fun moveCard(recycler: RecyclerView, state: LaneState, index: Int, focus: Boolean, prefix: Int) {
    val position = index + prefix
    val card = recycler.findViewHolderForAdapterPosition(position)?.itemView as? CollectionCardView
    val manager = recycler.layoutManager as? LinearLayoutManager ?: return
    val restore = pendingGridReveal
    if (focus && recycler === outer && restore != null && restore == pendingFocus) {
      // Scroll the attached row into view before moving focus from the grid back to its card.
      val lane = state.lane
      val space = recycler.height - recycler.paddingTop - recycler.paddingBottom
      val offset = ((space - pixels(lane.cardHeight + lane.rowGap)) / 2).coerceAtLeast(0)
      val row = manager.findViewByPosition(position) as? CollectionCardView
      if (row?.position == restore && !recycler.isComputingLayout) {
        recycler.scrollBy(0, row.top - recycler.paddingTop - offset)
      } else {
        manager.scrollToPositionWithOffset(position, offset)
      }
      restoreGridFocus(manager, position, restore)
      return
    }
    if (focus && card != null && card.requestFocus()) return
    val before = manager.findFirstVisibleItemPosition()
    val lane = state.lane
    val gap = pixels(lane.columnGap)
    val stride = if (manager.orientation == RecyclerView.HORIZONTAL)
      pixels(lane.tracks?.getOrNull(index)?.width ?: lane.cardWidth) + gap
    else pixels(lane.cardHeight + lane.rowGap)
    val extent = if (manager.orientation == RecyclerView.HORIZONTAL) recycler.width else recycler.height
    if (focus && manager.orientation == RecyclerView.HORIZONTAL && before >= 0 && !recycler.isComputingLayout) {
      // scrollToPositionWithOffset queues a layout that can be delayed while a
      // TV rail is embedded in the outer route scroll. Fill the next cards
      // synchronously so repeats keep a real focus target.
      val current = railOffset(state, before, recycler)
      if (current != null) {
        val viewport = extent - recycler.paddingLeft - recycler.paddingRight
        val start = state.widthBefore(index) + gap * index
        val target = if (index < before) start else maxOf(current, start + stride - gap - viewport)
        recycler.scrollBy((target - current) * if (rtl) -1 else 1, 0)
        tryPending(recycler, prefix)
        if (pendingFocus == null) return
      }
    }
    manager.scrollToPositionWithOffset(position, if (!focus || position < before) 0 else (extent - stride).coerceAtLeast(0))
    if (focus) recycler.postOnAnimation { tryPending(recycler, prefix) }
  }

  private fun restoreGridFocus(manager: LinearLayoutManager, index: Int, destination: Position, retries: Int = 12) {
    if (pendingGridReveal != destination || pendingFocus != destination || outer.layoutManager !== manager) return
    val view = manager.findViewByPosition(index) as? CollectionCardView
    if (view?.position == destination && !outer.isComputingLayout) {
      val inViewport = view.top >= outer.paddingTop && view.bottom <= outer.height - outer.paddingBottom
      if ((inViewport || retries == 0) && view.requestFocus()) return
    }
    if (retries > 0) outer.postOnAnimation { restoreGridFocus(manager, index, destination, retries - 1) }
  }

  private fun tryPending(recycler: RecyclerView, prefix: Int) {
    val destination = pendingFocus ?: return
    val card = recycler.findViewHolderForAdapterPosition(destination.index + prefix)?.itemView as? CollectionCardView
    if (card?.position == destination) card.requestFocus()
  }

  internal fun drawn() {
    if (!diagnostics || pendingKeyCount == 0) return
    val now = SystemClock.uptimeMillis()
    for (i in 0 until pendingKeyCount) Log.i(TAG, "Vela native ${surface()} key ${pendingKeys[i]} drawn $now")
    pendingKeyCount = 0
  }

  private fun surface() = if (model?.rows == true) "rows" else "grid"
  /** The header is drawn under the cards: a page's art reaches below its header, and lay over the first row.
   * It stays the front child, so a touch on its controls still finds them first. */
  override fun dispatchDraw(canvas: Canvas) {
    header?.let { if (it.visibility == VISIBLE) super.drawChild(canvas, it, drawingTime) }
    super.dispatchDraw(canvas)
    if (!diagnostics || !isShown) return
    val now = System.nanoTime()
    val interval = now - lastFrame
    if (lastFrame == 0L || interval > 250_000_000L) {
      // An idle gap is not a dropped frame. Start a new sample when drawing resumes.
      frameStart = now
      frameCount = 0
      worstFrame = 0
    } else {
      worstFrame = maxOf(worstFrame, interval)
    }
    lastFrame = now
    frameCount++
    if (now - frameStart >= 1_000_000_000L) {
      Log.i(TAG, "Vela native ${surface()} frames $frameCount worstMs ${worstFrame / 1_000_000f}")
      frameStart = now
      frameCount = 0
      worstFrame = 0
    }
  }

  private val focusChange = android.view.ViewTreeObserver.OnGlobalFocusChangeListener { old, next ->
    var ancestor = old
    while (ancestor != null && ancestor !== this) {
      if (ancestor === header && old != null) {
        lastHeaderFocus = WeakReference(old)
        break
      }
      ancestor = ancestor.parent as? View
    }
    if (old is CollectionCardView && owns(old) && (next !is CollectionCardView || !owns(next))) {
      reported = null
      model?.let { onItemBlur(mapOf("generation" to it.generation)) }
    }
  }

  private fun owns(card: CollectionCardView): Boolean {
    var ancestor = card.parent
    while (ancestor is View) {
      if (ancestor === this) return true
      ancestor = ancestor.parent
    }
    return false
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnGlobalFocusChangeListener(focusChange)
    // Titles that changed while a page covered this one asked for a layout nobody ran.
    post(layoutChildren)
    scheduleVisible()
  }

  override fun onDetachedFromWindow() {
    finishGridFling()
    finishGridHold(restore = false)
    finishRailHold(restore = false)
    viewTreeObserver.removeOnGlobalFocusChangeListener(focusChange)
    removeCallbacks(fireLong)
    removeCallbacks(reportFocus)
    removeCallbacks(visibleWork)
    removeCallbacks(layoutChildren)
    removeCallbacks(drainArtwork)
    selectedPress = null
    queuedFocus = null
    pendingGridReveal = null
    gridPosters.clear()
    posterWindow = null
    super.onDetachedFromWindow()
  }

  private inner class HeaderAdapter : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    init { setHasStableIds(true) }
    override fun getItemCount() = 1
    override fun getItemId(position: Int) = 0L
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(View(context)) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
      holder.itemView.layoutParams = RecyclerView.LayoutParams(LayoutParams.MATCH_PARENT, headerHeight)
    }
  }

  private inner class Cards(private val state: LaneState, private val horizontal: Boolean) :
    RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    init { setHasStableIds(true); state.adapter = this }
    override fun getItemCount() = state.lane.itemCount
    override fun getItemId(position: Int) = position.toLong()
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
      object : RecyclerView.ViewHolder(CollectionCardView(this@VelaCollectionView)) {}
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, index: Int) {
      val view = holder.itemView as CollectionCardView
      val lane = state.lane
      val track = lane.tracks?.getOrNull(index).takeIf { horizontal }
      val height = pixels(track?.height ?: lane.cardHeight)
      val params = RecyclerView.LayoutParams(
        if (horizontal) pixels(track?.width ?: lane.cardWidth) else LayoutParams.MATCH_PARENT, height)
      if (horizontal && track != null) {
        val room = (pixels(lane.cardHeight) - height).coerceAtLeast(0)
        params.topMargin = when (lane.align) {
          "center" -> room / 2
          "end" -> room
          else -> 0
        }
      }
      if (horizontal && index + 1 < lane.total) params.marginEnd = pixels(lane.columnGap)
      if (!horizontal) {
        val column = index % lane.columns
        val gap = pixels(lane.columnGap)
        params.marginStart = gap * column / lane.columns
        params.marginEnd = gap - gap * (column + 1) / lane.columns
        params.bottomMargin = pixels(lane.rowGap)
      }
      if (view.layoutParams?.width != params.width || view.layoutParams?.height != params.height ||
        (view.layoutParams as? RecyclerView.LayoutParams)?.let {
          it.marginEnd != params.marginEnd || it.marginStart != params.marginStart ||
            it.topMargin != params.topMargin || it.bottomMargin != params.bottomMargin
        } != false) view.layoutParams = params
      view.bind(Position(lane.id, index), state.cards[index])
    }

    override fun onViewAttachedToWindow(holder: RecyclerView.ViewHolder) {
      val view = holder.itemView as CollectionCardView
      view.post {
        if (view.isAttachedToWindow && pendingGridReveal == null && pendingFocus != null && view.position == pendingFocus) {
          view.requestFocus()
        }
      }
    }

    override fun onViewRecycled(holder: RecyclerView.ViewHolder) {
      (holder.itemView as CollectionCardView).clear()
    }
  }

  private inner class RowHolder : RecyclerView.ViewHolder(FrameLayout(context)) {
    private val wrapper = itemView as FrameLayout
    private val title = android.widget.TextView(context)
    val rail = RecyclerView(context)
    private var state: LaneState? = null
    init {
      wrapper.clipChildren = false
      wrapper.clipToPadding = false
      prepare(rail)
      rail.isNestedScrollingEnabled = false
      wrapper.addView(title, FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0))
      wrapper.addView(rail, FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0))
      rail.addOnScrollListener(object : RecyclerView.OnScrollListener() {
        override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) = scheduleVisible()
      })
    }

    fun bind(next: LaneState) {
      save()
      state = next
      val lane = next.lane
      val heading = lane.heading
      val headingHeight = pixels(heading?.float("height") ?: 0f)
      val style = heading?.optJSONObject("style")
      title.text = heading?.optString("text").orEmpty()
      title.setOnClickListener(if (heading?.optBoolean("pressable") == true) OnClickListener {
        model?.let { onLanePress(mapOf("generation" to it.generation, "lane" to lane.id)) }
      } else null)
      title.isClickable = heading?.optBoolean("pressable") == true
      title.isFocusable = false
      title.gravity = android.view.Gravity.TOP or android.view.Gravity.START
      if (android.os.Build.VERSION.SDK_INT >= 28) title.isAccessibilityHeading = true
      val family = style?.optString("fontFamily", "sans-serif") ?: "sans-serif"
      val weight = style?.optString("fontWeight")?.toIntOrNull() ?: 400
      title.typeface = com.facebook.react.common.assets.ReactFontManager.getInstance()
        .getTypeface(family, weight, style?.optString("fontStyle") == "italic", context.assets)
      title.setTextSize(android.util.TypedValue.COMPLEX_UNIT_DIP, style?.float("fontSize", 18f) ?: 18f)
      title.setTextColor(drawing.colour(style?.optString("color").orEmpty(), android.graphics.Color.WHITE))
      title.setPaddingRelative(pixels(lane.leading), 0, pixels(lane.trailing), 0)
      title.layoutParams = FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, headingHeight)
      rail.layoutParams = FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, pixels(lane.cardHeight)).apply { topMargin = headingHeight }
      wrapper.layoutParams = RecyclerView.LayoutParams(LayoutParams.MATCH_PARENT,
        headingHeight + pixels(lane.cardHeight + lane.rowGap))
      configureRail(rail, next)
      pendingFocus?.takeIf { it.lane == lane.id }?.let { moveCard(rail, next, it.index, true, 0) }
    }

    fun save() {
      val lane = state ?: return
      val manager = rail.layoutManager as? LinearLayoutManager ?: return
      val first = manager.findFirstVisibleItemPosition()
      val view = manager.findViewByPosition(first) ?: return
      lane.first = first
      lane.firstOffset = if (rtl) rail.width - rail.paddingRight - view.right else view.left - rail.paddingLeft
    }

    fun report() {
      val lane = state ?: return
      val manager = rail.layoutManager as? LinearLayoutManager ?: return
      val first = manager.findFirstVisibleItemPosition()
      if (first >= 0) reportRange(lane.lane.id, first, manager.findLastVisibleItemPosition() + 1)
    }

    fun recycle() {
      save()
      // A changed heading binds the row to a new holder before this one goes.
      if (state?.adapter === rail.adapter) state?.adapter = null
      state?.lastRange = null
      state = null
      rail.adapter = null
    }
  }

  private inner class Rows(private val lanes: MutableList<LaneState>) : RecyclerView.Adapter<RowHolder>() {
    init { setHasStableIds(true) }
    fun append(lane: LaneState) {
      lanes.add(lane)
      notifyItemInserted(lanes.lastIndex)
    }
    override fun getItemCount() = lanes.size
    override fun getItemId(position: Int) = position.toLong()
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = RowHolder()
    override fun onBindViewHolder(holder: RowHolder, position: Int) = holder.bind(lanes[position])
    override fun onViewRecycled(holder: RowHolder) = holder.recycle()
  }

  private companion object {
    const val TAG = "VelaCollection"
    const val GRID_ROWS_PER_SECOND = 5
    const val GRID_REPEAT_TIMEOUT = 170L
    const val RAIL_CARDS_PER_SECOND = 4f
    val EMPTY_STYLE = JSONObject()
    val CARD_UPDATE = Any()
    val parser = Executors.newSingleThreadExecutor { task -> Thread(task, "VelaCollectionData").apply { isDaemon = true } }
  }
}
