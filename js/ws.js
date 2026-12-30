/*
 * Minimal WebSocket helper for tosu counters: reconnects automatically and
 * attaches the overlay path (`?l=`) so tosu can route per-overlay settings.
 */
(function (root) {
  'use strict';

  function overlayPath() {
    return encodeURI((root.COUNTER_PATH || '').toString());
  }

  function connect(path, handlers) {
    var retryTimer = null;
    var socket = null;

    function open() {
      socket = new WebSocket('ws://' + location.host + path + '?l=' + overlayPath());

      socket.onopen = function () {
        if (handlers.onOpen) handlers.onOpen(socket);
      };

      socket.onmessage = function (event) {
        var data;
        try {
          data = JSON.parse(event.data);
        } catch (error) {
          return;
        }
        if (data == null || data.error != null) return;
        if (data.message != null && data.message.error != null) return;
        if (handlers.onMessage) handlers.onMessage(data);
      };

      socket.onclose = function () {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(open, 1000);
      };

      socket.onerror = function () {
        try {
          socket.close();
        } catch (error) {
          /* already closed */
        }
      };
    }

    open();
  }

  root.TosuSocket = { connect: connect };
})(typeof window !== 'undefined' ? window : this);
