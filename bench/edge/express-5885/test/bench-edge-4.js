// bench edge case: an inline regular-expression group inside a string path is rejected when the route is declared
'use strict'

var express = require('../')
  , assert = require('assert');

describe('app.router', function(){
  describe('inline groups', function(){
    it('should not be supported in string paths anymore', function(){
      var app = express();

      assert.throws(function () {
        app.get('/(.*)', function (req, res) {
          res.end();
        });
      });
    })
  })
})
