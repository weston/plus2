/*
 * twisty.js
 *
 * Started by Lucas Garron, July 22, 2011 at WSOH
 * Made classy by Jeremy Fleischman, October 7, 2011 during the flight to worlds
 *
 * Vendored from csTimer (https://github.com/cs0x7f/cstimer), GPL-3.0.
 * MODIFIED for plus2: removed the jQuery dependency, the csTimer touch-input
 * table, and the `kernel` coupling (config now comes from a small CSTCFG shim).
 * These modifications are also GPL-3.0; see public/cstimer/NOTICE.
 */
"use strict";

THREE.Ploy = function(points) {

	var tridata = [];
	for (var i = 0; i < points.length; i++) {
		tridata.push({x: points[i][0], y: points[i][1]});
	}

	// triangulate the polygon with holes
	var myTriangulator = new PNLTRI.Triangulator();
	var triangList = myTriangulator.triangulate_polygon( [tridata] );

	THREE.Geometry.call(this);
	for (var i = 0; i < points.length; i++) {
		this.vertices.push(new THREE.Vertex(new THREE.Vector3(points[i][0], points[i][1], 0)))
	}

	for (var i = 0; i < triangList.length; i++) {
		var tri = triangList[i];
		this.faces.push(new THREE.Face3(tri[0], tri[1], tri[2]));
		var mask = 0;
		for (var j = 0; j < 3; j++) {
			var gap = tri[j] - tri[(j + 1) % 3];
			if (gap != -1 && gap != points.length - 1) {
				mask |= 1 << j;
			}
		}
		this.faces[i].innerLineMask = mask;
	}

	this.computeCentroids();
	this.computeFaceNormals()
};
THREE.Ploy.prototype = new THREE.Geometry;
THREE.Ploy.prototype.constructor = THREE.Ploy;

window.twistyjs = (function() {
	/****************
	 *
	 * Twisty Plugins
	 *
	 * Plugins register themselves by calling twistyjs.registerTwisty.
	 * This lets plugins be defined in different files.
	 *
	 */

	var twistyjs = {};

	var twisties = {};
	twistyjs.registerTwisty = function(twistyName, twistyConstructor) {
		//	assert(!(twistyName in twisties));
		twisties[twistyName] = twistyConstructor;
	};

	twistyjs.axify = function(v1, v2, v3) {
		var ax = new THREE.Matrix4();
		ax.set(
			v1.x, v2.x, v3.x, 0,
			v1.y, v2.y, v3.y, 0,
			v1.z, v2.z, v3.z, 0,
			0, 0, 0, 1
		);
		return ax;
	}

	twistyjs.matrixVector3Dot = function(m, v) {
		return m.n14 * v.x + m.n24 * v.y + m.n34 * v.z;
	}

	twistyjs.TwistyScene = function() {
		// that=this is a Crockford convention for accessing "this" inside of methods.
		var that = this;

		var twisty = null;

		var moveProgress = null;
		var currentMove = null;
		var moveQueue = [];

		var camera, scene, renderer;
		var twistyCanvas;
		var touchCube;
		var cameraTheta = 0;
		var cameraPhi = 6;

		/*
		 * Initialization Methods
		 */
		var twistyContainer = document.createElement('div');
		twistyContainer.style.width = '100%';
		twistyContainer.style.height = '100%';
		twistyContainer.style.position = 'relative';

		this.getDomElement = function() {
			return twistyContainer;
		};
		this.getCanvas = function() {
			return twistyCanvas;
		};
		this.getTwisty = function() {
			return twisty;
		};

		this.initializeTwisty = function(twistyType) {
			moveQueue = [];
			currentMove = [];
			moveProgress = [];
			// We may have an animation queued up that is tied to the twistyCanvas.
			// Since we're about to destroy our twistyCanvas, that animation request
			// will never fire. Thus, we must explicitly stop animating here.
			stopAnimation();

			twistyContainer.innerHTML = '';

			/*
			 * Scene Setup
			 */

			scene = new THREE.Scene();

			/*
			 * 3D Object Creation
			 */

			twisty = createTwisty(twistyType);
			scene.addObject(twisty._3d);

			/*
			 * Go!
			 */

			renderer = new THREE.CanvasRenderer();
			twistyCanvas = renderer.domElement;

			twistyContainer.appendChild(twistyCanvas);
			// (csTimer touch-input table removed; plus2 drives moves via its own keybindings)
			// resize creates the camera and calls render()
			that.resize();
		}

		this.resize = function() {
			// This function should be called after setting twistyContainer
			// to the desired size.
			var min = Math.min(twistyContainer.clientWidth, twistyContainer.clientHeight);
			// plus2: shrink the canvas below the container size to leave background margin.
			var fit = parseFloat(CSTCFG.getProp('vrcFit', '1')) || 1;
			min = Math.round(min * fit);
			camera = new THREE.Camera(30, 1, 0, 1000);
			var ori = CSTCFG.getProp('vrcOri', '6,12');
			ori = ori.split(',');
			moveCamera(~~ori[0] - 6, ~~ori[1] - 6);
			camera.target.position = new THREE.Vector3(0, -0.075, 0);
			var pixels = Math.round(min * Math.min(2.5, window.devicePixelRatio || 1));
			renderer.setSize(pixels, pixels);
			twistyCanvas.style.width = twistyCanvas.style.height = min + 'px';
			render();
		};

		this.keydown = function(e) {
			var keyCode = e.keyCode;
			var ret = twisty.keydownCallback(twisty, e);

			switch (keyCode) {
				case 37:
					moveCameraDelta(1, 0);
					e.preventDefault && e.preventDefault();
					break;
				case 38:
					moveCameraDelta(0, 1);
					e.preventDefault && e.preventDefault();
					break;
				case 39:
					moveCameraDelta(-1, 0);
					e.preventDefault && e.preventDefault();
					break;
				case 40:
					moveCameraDelta(0, -1);
					e.preventDefault && e.preventDefault();
					break;
				default:
					ret && render();
			}
		};



		/**
		var clkPoint = null;

		function onCanvasDown(event) {
			if (!twisty.getRaycastMoves || !that.isMoveFinished()) {
				return;
			}
			fixTouchOffsets(event);
			var intObjs = getRaycastObjects(event, twistyCanvas);
			if (intObjs.length == 0) {
				return;
			}
			var moves = twisty.getRaycastMoves(twisty, intObjs);
			if (moves.length == 0) {
				return;
			}
			clkPoint = [event.offsetX, event.offsetY, moves];
			var projMatrix4 = new THREE.Matrix4().multiply(camera.projectionMatrix, camera.matrixWorldInverse);
			for (var i = 0; i < moves.length; i++) {
				var targetPoint = new THREE.Vector3().add(intObjs[0].point, moves[i][2]);
				projMatrix4.multiplyVector3(targetPoint);
				var x = (targetPoint.x + 1) / 2 * twistyCanvas.width;
				var y = -(targetPoint.y - 1) / 2 * twistyCanvas.height;
				var dx = x - event.offsetX;
				var dy = y - event.offsetY;
				var norm = Math.sqrt(dx * dx + dy * dy);
				moves[i][2] = [dx / norm, dy / norm];
			}
			return;
		}

		function fixTouchOffsets(event) {
			if (event.type.startsWith('touch')) {
				var rect = event.target.getBoundingClientRect();
				event.offsetX = (event.changedTouches[0].clientX - window.pageXOffset - rect.left);
				event.offsetY = (event.changedTouches[0].clientY - window.pageYOffset - rect.top);
			}
		}

		function onCanvasMove(event) {
			if (!clkPoint) {
				return;
			}
			fixTouchOffsets(event);
			var dx = event.offsetX - clkPoint[0];
			var dy = event.offsetY - clkPoint[1];
			if (Math.sqrt(dx * dx + dy * dy) < twistyCanvas.width * 0.05) {
				return;
			}
			triggerMove(dx, dy, clkPoint[2]);
		}

		function onCanvasUp(event) {
			if (!clkPoint) {
				return;
			}
			fixTouchOffsets(event);
			var dx = event.offsetX - clkPoint[0];
			var dy = event.offsetY - clkPoint[1];
			clkPoint = null;
			if (Math.sqrt(dx * dx + dy * dy) < twistyCanvas.width * 0.05) {
				return;
			}
			triggerMove(dx, dy);
		}

		function triggerMove(dx, dy) {
			var chk = [];
			var curMoves = clkPoint[2];
			for (var i = 0; i < curMoves.length; i++) {
				var moveXY = curMoves[i][2];
				var val = dx * moveXY[0] + dy * moveXY[1];
				var move = curMoves[i][0].slice();
				if (val < 0) {
					move[3] *= -1;
					val *= -1;
				}
				chk.push([val, move]);
			}
			chk.sort(function(a, b) {
				return b[0] - a[0];
			});
			that.addMoves([chk[0][1]]);
			clkPoint = null;
		}

		function getRaycastObjects(event, canvas) {
			var x = (event.offsetX / canvas.width) * 2 - 1;
			var y = -(event.offsetY / canvas.height) * 2 + 1;
			var origin = camera.position;
			var direction = new THREE.Vector3(x, y, 0);
			THREE.Matrix4.makeInvert(camera.projectionMatrix).multiplyVector3(direction);
			camera.matrixWorld.multiplyVector3(direction);
			direction.subSelf(origin).normalize();
			return new THREE.Ray(origin, direction).intersectScene(scene);
		}
		*/

		this.cam = function(deltaTheta, deltaPhi) {
			moveCameraDelta(deltaTheta, deltaPhi || 0);
		}

		// Plus2 draws from the live piece matrices, including partially rotated layers.
		function render() {
			if (twisty.type.drawCube) twisty.type.drawCube(twistyCanvas, twisty, cameraTheta, cameraPhi);
			else renderer.render(scene, camera);
		}

		function moveCameraDelta(deltaTheta, deltaPhi) {
			// Yaw wraps (full 360° spin); pitch stops just shy of the poles so
			// lookAt's fixed +Y up vector never degenerates.
			cameraTheta = (cameraTheta + deltaTheta) % 48;
			cameraPhi += deltaPhi;
			cameraPhi = Math.max(Math.min(cameraPhi, 11.9), -11.9);
			moveCamera(cameraTheta, cameraPhi, true);
		}

		function moveCamera(theta, phi, doRender) {
			cameraTheta = theta;
			cameraPhi = phi;
			var z = 2 * Math.sqrt(2) * Math.sin(phi * Math.TAU / 48);
			var xy = 2 * Math.sqrt(2) * Math.cos(phi * Math.TAU / 48);
			camera.position = new THREE.Vector3(xy * Math.sin(theta * Math.TAU / 48), z, xy * Math.cos(theta * Math.TAU / 48));
			if (doRender) {
				render();
			}
		}

		//callback(move, step), step: 0 move added, 1 move animation started, 2 move animation finished
		var moveListeners = [];
		this.addMoveListener = function(listener) {
			moveListeners.push(listener);
		};
		this.removeMoveListener = function(listener) {
			var index = moveListeners.indexOf(listener);
			//		assert(index >= 0);
			delete moveListeners[index];
		};

		function fireMoveAdded(movets) {
			for (var i = 0; i < moveListeners.length; i++) {
				moveListeners[i](movets[0], 0, movets[1]);
			}
		}

		function fireMoveStarted(movets) {
			for (var i = 0; i < moveListeners.length; i++) {
				moveListeners[i](movets[0], 1, movets[1]);
			}
		}

		function fireMoveEnded(movets) {
			for (var i = 0; i < moveListeners.length; i++) {
				moveListeners[i](movets[0], 2, movets[1]);
			}
		}

		function startMove() {
			currentMove.push(moveQueue.shift());
			moveProgress.push(0);
			fireMoveStarted(currentMove.at(-1));
		}

		this.addMoves = function(moves, ts) {
			var timestamp = ts || Date.now();
			var movets = [];
			for (var i = 0; i < moves.length; i++) {
				movets.push([moves[i], timestamp]);
			}
			movets.forEach(fireMoveAdded);
			if (~~CSTCFG.getProp('vrcSpeed', 100) == 0) {
				return this.applyMoves(moves, ts);
			}
			moveQueue = moveQueue.concat(movets);
			if (moveQueue.length > 0) {
				startAnimation();
			}
		};

		this.isMoveFinished = function() {
			return moveQueue.length == 0 && currentMove.length == 0 && cachedFireMoves.length == 0;
		}

		this.isAnimationFinished = function() {
			return currentMove.length == 0;
		}

		this.applyMoves = function(moves, ts) {
			var timestamp = ts || Date.now();
			var movets = [];
			for (var i = 0; i < moves.length; i++) {
				movets.push([moves[i], timestamp]);
			}
			moveQueue = moveQueue.concat(movets);
			while (cachedFireMoves.length != 0) {
				twisty.advanceMoveCallback(twisty, cachedFireMoves[0][0]);
				fireMoveEnded(cachedFireMoves.shift());
			}
			while (moveQueue.length > 0) {
				if (this.isAnimationFinished()) {
					startMove();
				}
				twisty.advanceMoveCallback(twisty, currentMove[0][0]);
				fireMoveEnded(currentMove.shift());
				moveProgress.shift();
			}
			render();
		};

		var cachedFireMoves = [];

		function stepAnimation(animationStep) {
			for (var i = 0; i < moveProgress.length; i++) {
				moveProgress[i] += animationStep;
			}
			if (moveProgress[0] < 1) {
				for (var i = 0; i < currentMove.length; i++) {
					twisty.animateMoveCallback(twisty, currentMove[i][0], moveProgress[i], animationStep);
				}
			} else {
				cachedFireMoves.push(currentMove.shift());
				moveProgress.shift();
				if (currentMove.length == 0) {
					while (cachedFireMoves.length != 0) {
						twisty.advanceMoveCallback(twisty, cachedFireMoves[0][0]);
						fireMoveEnded(cachedFireMoves.shift());
					}
				}
				if (moveQueue.length == 0 && currentMove.length == 0) {
					stopAnimation();
				} else if (currentMove.length == 0) {
					startMove();
				}
			}
		}

		var pendingAnimationLoop = null;

		function stopAnimation() {
			if (pendingAnimationLoop !== null) {
				cancelRequestAnimFrame(pendingAnimationLoop);
				pendingAnimationLoop = null;
			}
		}

		function startAnimation() {
			if (pendingAnimationLoop === null) {
				//log("Starting move queue: " + movesToString(moveQueue));
				startMove();
				lastTimeStamp = Date.now();
				pendingAnimationLoop = requestAnimFrame(animateLoop, twistyCanvas);
			} else if (!currentMove[0] || twisty.isParallelMove(twisty, currentMove[0][0], moveQueue[0][0])) {
				//			console.log('parallel');
				startMove();
			}
		}

		var lastTimeStamp = 0;

		function animateLoop(timeStamp) {
			timeStamp = Date.now();
			var timeProgress = (timeStamp - lastTimeStamp) / (CSTCFG.getProp('vrcSpeed', 100) || 1e-3) * (moveQueue.length + 2) / 2;
			lastTimeStamp = timeStamp;
			stepAnimation(Math.max(Math.min(timeProgress, 1), 0.0001) /*animationStep*/ );
			render();

			// That was fun, lets do it again!
			// We check pendingAnimationLoop first, because the loop
			// may have been cancelled during stepAnimation().
			if (pendingAnimationLoop !== null) {
				pendingAnimationLoop = requestAnimFrame(animateLoop, twistyCanvas);
			}
		}

		function createTwisty(twistyType) {
			var twistyCreateFunction = twisties[twistyType.type];
			if (!twistyCreateFunction) {
				//			err('Twisty type "' + twistyType.type + '" is not recognized!');
				return null;
			}

			// TODO - discuss the class heirarchy with Lucas
			//  Does it make sense for a TwistyScene to have an addMoves method?
			//  Scene implies (potentially) multiple twisties.
			//   Perhaps rename TwistyScene -> TwistyContainer?
			//  Alertatively, TwistyScene could become a Twisty base class,
			//  and twisty instances inherit useful stuff like addMoves.
			//
			//  I personally prefer the first method for a couple of reasons:
			//   1. Classical inheritance in javascript is funky. This isn't a good
			//      reson to not do it, just personal preference.
			//   2. Creating a new twisty doesn't force recreation of the TwistyScene.
			//      Maybe this isn't an important case to optimize for, but to me
			//      it's evidence that having a persistent TwistyScene is the right
			//      way to go.
			return twistyCreateFunction(that, twistyType);
		}
	}
	return twistyjs;

})();
