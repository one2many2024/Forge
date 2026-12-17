// bench edge case: the old optional modifier ":param?" is rejected when the route is declared
'use strict'

var express = require('../')
  , assert = require('assert');

describe('app.router', function(){
  describe(':name?', function(){
    it('should not be supported anymore', function(){
      var app = express();

      assert.throws(function () {
        app.get('/user/:id?', function (req, res) {
          res.end();
        });
      });
    })
  })
})
